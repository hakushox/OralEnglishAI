"""安装版 Chrome 桥接。仅在用户主动连接后，随安装版升级刷新自己的注册。"""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

from web import bundle
from web.chrome_host import HOST, ORIGIN


def manifest(executable):
    return dict(name=HOST, description='SpeakNatural Immersive Translator',
                type='stdio', path=str(executable), allowed_origins=[ORIGIN])


def native_main(args):
    if not args or args[0] != ORIGIN:
        return 1
    if sys.platform == 'win32':
        import msvcrt
        for stream in (sys.stdin, sys.stdout):
            msvcrt.setmode(stream.fileno(), os.O_BINARY)
    output = sys.stdout.buffer
    sys.stdout = sys.stderr
    from web.chrome_host import serve
    serve(sys.stdin.buffer, output)
    return 0


def launch(learning):
    # 进程不能继承本机消息的标准输入输出，否则 Chrome 无法及时回收连接。
    if sys.platform == 'win32':
        root = Path(sys.executable).parent
        cmd = [str(root/'pythonw.exe'), '-B', str(root/'run_web.py')]
    else:
        cmd = [sys.executable]
    if learning:
        cmd.append('--learning')
    env = dict(os.environ, PYINSTALLER_RESET_ENVIRONMENT='1')
    env.pop('BROWSER', None)
    subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                     stderr=subprocess.DEVNULL, env=env, cwd=str(Path(sys.executable).parent),
                     start_new_session=sys.platform != 'win32',
                     creationflags=0x00000008 if sys.platform == 'win32' else 0)


def replace_file(path, content):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        f.write(content)
    Path(f.name).replace(path)


def connect(*, refresh=False):
    from web import runtime
    if not bundle.installed() or sys.platform not in ('darwin','win32'):
        return False
    folder = runtime.SAVE_DIR/'ChromeExtension'
    if sys.platform == 'darwin':
        exe = Path(sys.executable)
        config = Path.home()/'Library/Application Support/Google/Chrome/NativeMessagingHosts'/(HOST+'.json')
        if refresh:
            if not config.exists() or json.loads(config.read_text(encoding='utf-8')) != manifest(exe):
                return False
    else:
        import winreg
        exe = Path(sys.executable).with_name('SpeakNaturalHost.exe')
        config = runtime.SAVE_DIR/(HOST+'.json')
        key = r'Software\Google\Chrome\NativeMessagingHosts' + chr(92) + HOST
        if refresh:
            try:
                if winreg.QueryValue(winreg.HKEY_CURRENT_USER,key) != str(config):
                    return False
            except OSError:
                return False
    src = bundle.resource('chrome','extension')
    if not exe.is_file() or not (src/'manifest.json').is_file():
        raise FileNotFoundError
    for file in sorted(src.iterdir(),key=lambda f:f.name=='manifest.json'):
        if file.is_file() and file.suffix in ('.js','.html','.png','.json'):
            dest = folder/file.name
            content = file.read_bytes()
            if not dest.is_file() or dest.read_bytes()!=content:
                replace_file(dest,content)
    replace_file(config,json.dumps(manifest(exe),ensure_ascii=False,indent=2).encode())
    if sys.platform=='win32':
        winreg.SetValue(winreg.HKEY_CURRENT_USER,key,winreg.REG_SZ,str(config))
    if not refresh:
        if sys.platform=='darwin':
            subprocess.Popen(['/usr/bin/open',str(folder)])
        else:
            os.startfile(str(folder))
    return True
