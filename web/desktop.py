"""安装版的菜单栏、托盘、启动错误提示和本机日志。"""
import logging
import os
import subprocess
import sys
import threading
import webbrowser
from logging.handlers import RotatingFileHandler
from pathlib import Path


def log_path():
    base = (Path(os.environ['LOCALAPPDATA']) if sys.platform == 'win32'
            else Path.home() / 'Library' / 'Logs')
    return base / 'SpeakNatural' / 'runtime.log'


class LogStream:
    encoding = 'utf-8'

    def __init__(self, logger):
        self.logger = logger

    def write(self, text):
        if text.strip():
            self.logger.info(text.rstrip())
        return len(text)

    def flush(self):
        pass

    def isatty(self):
        return False


def setup_log():
    path = log_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    handler = RotatingFileHandler(path, maxBytes=1024 * 1024, backupCount=2, encoding='utf-8')
    handler.setFormatter(logging.Formatter('%(asctime)s %(message)s'))
    log = logging.getLogger('SpeakNatural')
    log.setLevel(logging.INFO)
    log.propagate = False
    log.addHandler(handler)
    sys.stdout = sys.stderr = LogStream(log)


def alert(message):
    if sys.platform == 'win32':
        import ctypes
        ctypes.windll.user32.MessageBoxW(None, message, 'SpeakNatural', 0x10)
    else:
        from AppKit import NSAlert
        box = NSAlert.alloc().init()
        box.setMessageText_('SpeakNatural')
        box.setInformativeText_(message)
        box.runModal()


def open_log():
    if sys.platform == 'win32':
        os.startfile(str(log_path()))
    else:
        subprocess.Popen(['/usr/bin/open', '-t', str(log_path())])


def serve(server, url):
    """托盘占主线程，服务正常退出、更新或启动失败时一并关闭托盘。"""
    import pystray
    from PIL import Image
    from web import bundle
    if sys.platform == 'darwin':
        import AppKit
        from PyObjCTools import AppHelper
        AppKit.NSApplication.sharedApplication().setActivationPolicy_(
            AppKit.NSApplicationActivationPolicyAccessory)

    item = pystray.MenuItem
    menu = pystray.Menu(
        item('打开学习界面', lambda: webbrowser.open(url), default=True),
        item('设置', lambda: webbrowser.open(url + '/?panel=settings')),
        item('检查更新', lambda: webbrowser.open(url + '/?panel=updates')),
        item('查看运行日志', open_log),
        pystray.Menu.SEPARATOR,
        item('退出 SpeakNatural', lambda: setattr(server, 'should_exit', True)),
    )
    with Image.open(bundle.resource('web', 'static', 'tray.png')) as image:
        icon = pystray.Icon('SpeakNatural', image.convert('RGBA'), 'SpeakNatural', menu)

    failed = []

    def worker():
        try:
            server.run()
        except BaseException as exc:
            failed.append(exc)
        finally:
            if sys.platform == 'darwin':
                AppHelper.callAfter(icon.stop)
            else:
                icon.stop()

    thread = threading.Thread(target=worker, name='本机服务')

    def ready(icon):
        thread.start()
        if sys.platform == 'darwin':
            AppHelper.callAfter(setattr, icon, 'visible', True)
        else:
            icon.visible = True

    try:
        icon.run(setup=ready)
    finally:
        server.should_exit = True
        if thread.ident is not None:
            thread.join()
    if failed:
        raise RuntimeError('本机服务启动失败') from failed[0]
