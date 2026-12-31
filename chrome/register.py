"""注册当前用户的 Chrome 本机翻译组件，项目移动后重新运行。"""
import json
import shlex
import sys
from pathlib import Path

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root))
from web.chrome_host import HOST, ORIGIN

if sys.platform != 'darwin':
    raise SystemExit('本地试用版目前只支持 macOS 注册。')
folder = Path.home() / 'Library/Application Support/Google/Chrome/NativeMessagingHosts'
folder.mkdir(parents=True, exist_ok=True)
launcher = folder / (HOST + '.sh')
manifest = folder / (HOST + '.json')
command = [str(root / 'venv/bin/python'), '-I', '-B', str(root / 'web/chrome_host.py')]
if not Path(command[0]).is_file():
    raise SystemExit('请先安装项目虚拟环境。')
launcher.write_text('#!/bin/sh\nexec ' + shlex.join(command) + ' "$@"\n', encoding='utf-8')
launcher.chmod(0o700)
config = dict(name=HOST, description='SpeakNatural 双语阅读', type='stdio',
              path=str(launcher), allowed_origins=[ORIGIN])
manifest.write_text(json.dumps(config, ensure_ascii=False, indent=2), encoding='utf-8')
print('已注册本机翻译组件。扩展目录', root / 'chrome/extension')
