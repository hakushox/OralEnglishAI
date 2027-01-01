"""浏览器版启动标识、单实例和本机操作保护。"""
import hashlib
import os
import re
import secrets
import sqlite3
import subprocess
import sys
import time
import webbrowser
from contextlib import closing, contextmanager
from datetime import datetime

import httpx
from fastapi import HTTPException, Request

from save_path import SAVE_DIR
from web import bundle
from web.version import VERSION

STARTED = datetime.now().strftime('%Y-%m-%d %H:%M:%S')
INSTANCE = secrets.token_hex(12)
shutdown = None
desktop_mode = False
learning = False
activate = None


def revision():
    if bundle.installed():
        return VERSION
    root = bundle.resource()
    files = [root / 'run_web.py', *sorted((root / 'web').glob('*.py')),
             *sorted((root / 'web/static').glob('*'))]
    summary = hashlib.sha256()
    for path in files:
        if path.is_file():
            summary.update(path.read_bytes())
    return summary.hexdigest()[:12]


LOADED = revision()


def info():
    return dict(product='SpeakNatural', version=VERSION, instance=INSTANCE, started=STARTED,
                desktop=desktop_mode, installed=bundle.installed(), revision=LOADED, changed=revision() != LOADED)


def require_local(request: Request):
    """只允许同源页面明确发起安装、下载和退出操作。"""
    host = request.headers.get('host', '')
    if not (re.fullmatch(r'(?:127\.0\.0\.1|localhost):\d+', host)
            and request.headers.get('origin') == 'http://' + host
            and request.headers.get('x-speaknatural') == INSTANCE):
        raise HTTPException(403, '请从本机应用页面操作')


def open_page(url):
    """Mac 安装版通过系统打开网址，失败时给出可以手动访问的地址。"""
    if sys.platform != 'darwin' or not bundle.installed():
        return webbrowser.open(url)
    try:
        subprocess.run(['/usr/bin/open', url], check=True, timeout=8)
        print('已请求默认浏览器打开', url)
        return True
    except (OSError, subprocess.SubprocessError) as exc:
        from web.desktop import alert
        print('打开网页失败', type(exc).__name__)
        alert(f'无法自动打开浏览器，请手动访问 {url}')
        return False


def probe(port):
    base = f'http://127.0.0.1:{port}'
    try:
        with httpx.Client(timeout=0.7, trust_env=False) as client:
            r = client.get(base + '/api/runtime')
            if r.status_code == 200 and r.json().get('product') == 'SpeakNatural':
                return r.json()
            if r.status_code == 404:
                page = client.get(base + '/').text
                if '<title>SpeakNatural</title>' in page and 'id="v-word"' in page:
                    return {'version': '旧版'}
    except (httpx.HTTPError, ValueError, AttributeError):
        pass
    return None


@contextmanager
def single_instance(preferred, pick_port):
    """同一用户、同一端口配置只启动一次；崩溃后由操作系统自动释放锁。"""
    marker = SAVE_DIR / f'web-{preferred}.port'
    with closing(sqlite3.connect(SAVE_DIR / f'web-{preferred}.lock', timeout=0)) as lock:
        try:
            lock.execute('BEGIN IMMEDIATE')
        except sqlite3.OperationalError as exc:
            if getattr(exc, 'sqlite_errorcode', None) not in (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED):
                raise
            for _ in range(40):
                try:
                    port = int(marker.read_text(encoding='ascii'))
                except (OSError, ValueError):
                    port = None
                service = probe(port) if port else None
                if service:
                    if service.get('desktop'):
                        with httpx.Client(timeout=3, trust_env=False) as client:
                            base = f'http://127.0.0.1:{port}'
                            response = client.post(base + ('/api/activate?learning=true' if learning else '/api/activate'), headers={
                                'Origin': base, 'X-SpeakNatural': service['instance']})
                            response.raise_for_status()
                        if service.get('version') != VERSION:
                            raise RuntimeError('请关闭旧版学习窗口，再打开新版。')
                    elif desktop_mode:
                        from web.desktop import confirm_switch
                        if confirm_switch():
                            # 确认后再次核对实例，只向刚确认的服务发送退出指令。
                            if not service.get('instance') or (probe(port) or {}).get('instance') != service['instance']:
                                raise RuntimeError('浏览器版已变化，请重新打开应用。')
                            base = f'http://127.0.0.1:{port}'
                            with httpx.Client(timeout=3,trust_env=False) as client:
                                response = client.post(base + '/api/exit',headers={
                                    'Origin':base, 'X-SpeakNatural':service['instance']})
                                response.raise_for_status()
                                if not response.json().get('ok'):
                                    raise RuntimeError('浏览器版无法退出，请在原窗口退出程序。')
                            for _ in range(120):
                                try:
                                    lock.execute('BEGIN IMMEDIATE')
                                except sqlite3.OperationalError:
                                    time.sleep(.1)
                                    continue
                                break
                            else:
                                raise RuntimeError('浏览器版仍在退出，请稍后再打开。')
                            break
                    elif service.get('revision') != LOADED or service.get('changed'):
                        print('检测到不同版本，请在已打开的 SpeakNatural 中退出服务，再重新启动。')
                        open_page(f'http://127.0.0.1:{port}/?restart=1')
                    else:
                        print('已打开正在运行的 SpeakNatural。')
                        open_page(f'http://127.0.0.1:{port}/')
                    yield None
                    return
                time.sleep(0.25)
            else:
                raise RuntimeError('已有实例正在启动或暂时未响应，请查看原来的应用窗口。')
        if probe(preferred):
            raise RuntimeError('旧版 SpeakNatural 正在运行，请先在原终端按 Ctrl+C 退出，再启动新版。')
        port = pick_port(preferred)
        marker.write_text(str(port), encoding='ascii')
        try:
            yield port
        finally:
            marker.unlink(missing_ok=True)


def open_ready(server, url):
    for _ in range(300):
        if server.started:
            if os.environ.get('BROWSER') != 'true':
                open_page(url)
            return
        time.sleep(0.1)
