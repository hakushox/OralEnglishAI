"""安装版的独立窗口、启动错误提示和本机日志。"""
import logging
import os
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


def confirm_switch():
    message = '浏览器版正在运行。退出浏览器版并打开 App？请先保存未提交的内容，浏览器中的练习将断开。'
    if sys.platform == 'win32':
        import ctypes
        return ctypes.windll.user32.MessageBoxW(None, message, 'SpeakNatural', 0x124) == 6
    from AppKit import NSAlert
    box = NSAlert.alloc().init()
    box.setMessageText_('切换至 SpeakNatural App')
    box.setInformativeText_(message)
    box.addButtonWithTitle_('取消')
    box.addButtonWithTitle_('切换到 App')
    return box.runModal() == 1001


def check_engine():
    """不允许 Windows 静默回落到不支持本应用的旧版 IE。"""
    if sys.platform != 'win32':
        return
    import ctypes
    from webview.platforms import winforms
    if winforms.renderer == 'edgechromium':
        return
    if ctypes.windll.user32.MessageBoxW(
            None, '需要 Microsoft Edge WebView2 运行时。现在打开微软下载页吗？安装后请重新启动。',
            'SpeakNatural', 0x24) == 6:
        webbrowser.open('https://developer.microsoft.com/microsoft-edge/webview2/')
    raise SystemExit(1)


def serve(server, url):
    """主线程运行唯一窗口，关闭窗口或退出本机服务都会结束整个应用。"""
    import time
    import webview
    from web import bundle, runtime

    check_engine()
    webview.settings['ALLOW_FILE_URLS'] = False
    webview.settings['OPEN_EXTERNAL_LINKS_IN_BROWSER'] = True
    wake = threading.Event()
    runtime.activate = wake.set
    failed = []

    def worker():
        try:
            server.run()
        except BaseException as exc:
            failed.append(exc)

    thread = threading.Thread(target=worker, name='本机服务', daemon=True)
    thread.start()
    try:
        deadline = time.monotonic() + 30
        while not server.started:
            if not thread.is_alive() or time.monotonic() >= deadline:
                raise RuntimeError('本机服务未能启动，请检查端口。') from (failed[0] if failed else None)
            time.sleep(0.05)

        entry = '/#learning' if runtime.learning else '/'
        runtime.learning = False
        window = webview.create_window('SpeakNatural', url + entry, width=1240, height=820,
                                       min_size=(740, 540), background_color='#16161a')

        def stop():
            server.should_exit = True

        window.events.closing += stop

        def watch():
            # 设置退出、安装更新或服务异常也应关闭窗口。
            while thread.is_alive() and not window.events.closed.is_set():
                if wake.wait(0.2):
                    wake.clear()
                    window.restore()
                    window.show()
                    if runtime.learning:
                        runtime.learning = False
                        window.evaluate_js("document.querySelector('[data-view=archive]')?.click()")
            if not window.events.closed.is_set():
                window.destroy()

        options = {}
        if sys.platform == 'win32':
            options.update(gui='edgechromium', icon=str(bundle.resource('icon.ico')))
        webview.start(watch, private_mode=False,
                      storage_path=str(runtime.SAVE_DIR / 'WebView'), **options)
    finally:
        runtime.activate = None
        server.should_exit = True
        thread.join(timeout=5)
    if failed:
        raise RuntimeError('本机服务异常退出。') from failed[0]
