#!/usr/bin/env python3
"""
SpeakNatural 浏览器版打包脚本（macOS / Windows 通用）。

    python build_web.py          只打包，产物在 dist/SpeakNatural/
    python build_web.py --app    打包并塞进 SpeakNaturalLauncher.app（仅 macOS）

为什么是 .py 而不是直接写在 build_web.sh 或 workflow 里：Windows 跑不了 shell 脚本，
而 pyinstaller 的参数（尤其那串 --collect-all）一旦抄成两份，迟早会对不上。
这里是唯一的事实来源，build_web.sh 和 .github/workflows/build.yml 都只是调它。

终端版（edgetts.py）的打包命令在 notes 里，产物同名，别混着用。
"""

import os
import hashlib
import tempfile
import urllib.request
import zipfile
import plistlib
import shutil
import subprocess
import sys
from pathlib import Path

from web.version import VERSION

ROOT = Path(__file__).resolve().parent
NAME = 'SpeakNatural'

# --add-data 的分隔符：Windows 是分号，其它是冒号。抄错了静态文件就进不去包，
# 表现成打开是白页
SEP = ';' if os.name == 'nt' else ':'

ICON = 'images/icon.ico' if os.name == 'nt' else 'images/icon.icns'

# 这些包有 pyinstaller 静态分析看不见的东西：
#   faster_whisper / ctranslate2 / onnxruntime —— 二进制扩展 + 数据文件
#   huggingface_hub —— 首次运行要下模型
#   uvicorn / fastapi —— 大量动态 import 的协议实现
#   edge_tts / ollama —— 走 aiohttp / httpx
COLLECT = [
    'faster_whisper', 'ctranslate2', 'onnxruntime', 'huggingface_hub',
    'uvicorn', 'fastapi', 'edge_tts', 'ollama',
]

# jedi 是 ipython 的依赖（28M），顺着 import 链被卷进来，浏览器版一行都用不到。
# 排掉它包能小一成多。IPython 本身同理。
EXCLUDE = ['jedi', 'IPython', 'parso']


def build():
    # 隐式导入缺失只会触发打包警告，必须在构建前验证窗口运行时。
    import importlib.util
    if not importlib.util.find_spec('webview'):
        sys.exit('缺少 pywebview，请先安装 requirements-web.txt 中的发行依赖')
    cmd = [
        sys.executable, '-m', 'PyInstaller',
        '--clean', '--noconfirm',
        '--name', NAME,
        '--noconsole' if os.name == 'nt' else '--console',
        '--hidden-import', 'webview.platforms.cocoa' if sys.platform == 'darwin' else 'webview.platforms.winforms',
        '--collect-data', 'webview',
        '--icon', ICON,
        '--add-data', f'web/static{SEP}web/static',
        '--add-data', f'chrome/extension{SEP}chrome/extension',
        'run_web.py',
    ]
    for pkg in COLLECT:
        cmd[-1:-1] = ['--collect-all', pkg]
    for mod in EXCLUDE:
        cmd[-1:-1] = ['--exclude-module', mod]

    print('$ ' + ' '.join(cmd), flush=True)
    subprocess.run(cmd, cwd=ROOT, check=True)

    out = ROOT / 'dist' / NAME
    size = sum(f.stat().st_size for f in out.rglob('*') if f.is_file())
    print(f'\n✅ 产物：{out}  ({size / 1024 / 1024:.0f}M，按文件字节数算，du 看会小一些）')
    return out


# ---------- macOS 的 .app 壳 ----------

def make_bundle(built):
    """在 dist/ 里生成一个可双击的 SpeakNatural.app（macOS）。

    跟仓库里那个手工做的 SpeakNaturalLauncher.app 是两套东西：那个是
    osacompile 出来的 AppleScript applet，被 .gitignore 挡着进不了 CI。
    这个是现生成的，CI 和本机出的包因此完全一致。
    """
    app = ROOT / 'dist' / f'{NAME}.app'
    shutil.rmtree(app, ignore_errors=True)
    macos = app / 'Contents' / 'MacOS'
    res = app / 'Contents' / 'Resources'
    macos.mkdir(parents=True)
    res.mkdir(parents=True)

    # 真正的主程序放进 MacOS，系统才能从应用包读取名称、图标和麦克风用途。
    shutil.copy2(built / NAME, macos / NAME)
    # PyInstaller 在 .app 中固定从 Frameworks 加载，混合数据目录放 Resources 供签名校验。
    shutil.copytree(built / '_internal', res / '_internal', symlinks=True)
    (app / 'Contents' / 'Frameworks').symlink_to('Resources/_internal')
    shutil.copy2(ROOT / 'images' / 'icon.icns', res / 'icon.icns')
    (macos / NAME).chmod(0o755)

    version = VERSION
    with open(app / 'Contents' / 'Info.plist', 'wb') as f:
        plistlib.dump({
            'CFBundleName': NAME,
            'CFBundleDisplayName': NAME,
            'CFBundleIdentifier': 'com.hakushox.speaknatural',
            'CFBundleExecutable': NAME,
            'CFBundleIconFile': 'icon.icns',
            'CFBundlePackageType': 'APPL',
            'CFBundleShortVersionString': version,
            'CFBundleVersion': version,
            'LSMinimumSystemVersion': '11.0',
            'NSHighResolutionCapable': True,
            'NSMicrophoneUsageDescription': '启用语音输入后，用麦克风录制英语练习和追问。',
        }, f)

    # 临时签名（ad-hoc）。不是为了过公证 —— 没有开发者账号也做不到 ——
    # 而是完全没签名的包在新系统上更容易被判成"已损坏"，连"仍要打开"都给不出来。
    subprocess.run(['codesign', '--force', '--deep', '--sign', '-', str(app)], check=True)
    subprocess.run(['codesign', '--verify', '--deep', '--strict', str(app)], check=True)

    print(f'✅ 应用：{app}')
    return app


def into_app(built):
    """把产物塞进 macOS 的 .app 壳里。壳本身是手工做的 AppleScript applet，
    它只认死路径 Contents/Resources/SpeakNatural/SpeakNatural，所以名字不能改。"""
    res = ROOT / 'SpeakNaturalLauncher.app' / 'Contents' / 'Resources'
    if not res.is_dir():
        sys.exit(f'没找到 {res}')
    target = res / NAME
    shutil.rmtree(target, ignore_errors=True)
    shutil.copytree(built, target)
    (target / NAME).chmod(0o755)
    print(f'✅ 已写入 {res.parent.parent.name}（双击即启动浏览器版）')


def windows_installer():
    """使用官方嵌入版和 Windows 原生依赖，允许在非 Windows 主机制作相同安装器。"""
    digest = '9e35319bffedab8b36ad44d8f377cb4f1733bcec257a0b6d04d94f01486ddb38'
    name = f'{NAME}-v{VERSION}-Windows-x64.exe'
    (ROOT / 'dist').mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        stage = Path(tmp)
        out = stage / 'payload'
        archive = stage / 'python.zip'
        url = 'https://www.python.org/ftp/python/3.13.17/python-3.13.17-embed-amd64.zip'
        if os.getenv('SN_PYTHON_ZIP'):
            shutil.copyfile(os.environ['SN_PYTHON_ZIP'], archive)
        else:
            urllib.request.urlretrieve(url, archive)
        if hashlib.sha256(archive.read_bytes()).hexdigest() != digest:
            raise ValueError('嵌入式运行时校验失败')
        with zipfile.ZipFile(archive) as source:
            source.extractall(out)
        (out / 'python313._pth').write_text('python313.zip\n.\npackages\nimport site\n', encoding='ascii')
        (out / 'SpeakNatural.install').write_text(VERSION, encoding='ascii')
        # proxy_tools 只发布源码，先构建纯 Python 通用轮子，其余依赖仍强制使用二进制包。
        subprocess.run([sys.executable, '-m', 'pip', 'wheel', '--no-deps', '--wheel-dir',
                        str(stage), 'proxy_tools==0.1.0'], check=True)
        subprocess.run(['uv', 'pip', 'install', '--find-links', str(stage), '--target', str(out / 'packages'),
                        '--python-platform', 'x86_64-pc-windows-msvc', '--python-version', '3.13',
                        '--only-binary', ':all:', '-r', str(ROOT / 'requirements-web.txt')], check=True)
        for file in ('run_web.py', 'ollama_setup.py', 'review.py', 'save_path.py', 'images/icon.ico'):
            shutil.copy2(ROOT / file, out)
        shutil.copytree(ROOT / 'chrome' / 'extension', out / 'chrome' / 'extension')
        shutil.copy2(out / 'python.exe', out / 'SpeakNaturalHost.exe')
        shutil.copy2(ROOT / '.github' / 'reader-site.py', out / 'sitecustomize.py')
        shutil.copytree(ROOT / 'web', out / 'web',
                        ignore=shutil.ignore_patterns('__pycache__', 'test_*.py', 'mac_menu.py', '*.pyc', '.DS_Store'))
        keys = ('GROQ_API_KEY', 'CEREBRAS_API_KEY', 'CLOUDFLARE_API_KEY', 'CLOUDFLARE_ACCOUNT_ID')
        (out / 'API_KEY.py').write_text(''.join(f"{k} = 'PLACEHOLDER-NO-CLOUD-KEY'\n" for k in keys),
                                        encoding='ascii')
        shutil.copy2(ROOT / '.github/windows.nsi', stage)
        flag = '/' if os.name == 'nt' else '-'
        subprocess.run(['makensis', flag + 'INPUTCHARSET', 'UTF8', flag + 'DVERSION=' + VERSION,
                        'windows.nsi'], cwd=stage, check=True)
        shutil.copy2(stage / name, ROOT / 'dist' / name)


def mac_installer(app):
    """保留应用签名、权限和符号链接，提供拖入应用程序文件夹的安装入口。"""
    target = ROOT / 'dist' / f'{NAME}-v{VERSION}-macOS-arm64.dmg'
    with tempfile.TemporaryDirectory() as tmp:
        subprocess.run(['ditto', str(app), str(Path(tmp) / app.name)], check=True)
        (Path(tmp) / 'Applications').symlink_to('/Applications')
        subprocess.run(['hdiutil', 'create', '-ov', '-volname', NAME, '-srcfolder', tmp,
                        '-format', 'UDZO', str(target)], check=True)
        subprocess.run(['hdiutil', 'verify', str(target)], check=True)


if __name__ == '__main__':
    if '--windows-installer' in sys.argv:
        windows_installer()
        sys.exit(0)
    if '--mac-installer' in sys.argv:
        import platform
        if sys.platform != 'darwin' or platform.machine() != 'arm64':
            sys.exit('请使用 Apple Silicon 构建 Mac 安装包')
        # 禁止将开发者的密钥编入公开安装包。
        from API_KEY import GROQ_API_KEY, CEREBRAS_API_KEY, CLOUDFLARE_API_KEY, CLOUDFLARE_ACCOUNT_ID
        if any(key != 'PLACEHOLDER-NO-CLOUD-KEY' for key in
               (GROQ_API_KEY, CEREBRAS_API_KEY, CLOUDFLARE_API_KEY, CLOUDFLARE_ACCOUNT_ID)):
            sys.exit('请在隔离的发行目录使用占位密钥构建')
    built = build()
    if sys.platform == 'darwin':
        app = make_bundle(built)
        if '--mac-installer' in sys.argv:
            mac_installer(app)
        if '--app' in sys.argv:
            into_app(built)         # 另外再写进仓库里那个手工 AppleScript 壳
