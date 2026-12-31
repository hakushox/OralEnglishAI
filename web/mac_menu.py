"""Mac 菜单栏和 Finder 再次打开事件。所有界面操作都在主线程执行。"""
import threading
import traceback

import AppKit
import objc
from Foundation import NSObject, NSTimer

from web import bundle, runtime
from web.desktop import alert, open_log


class SpeakNaturalDelegate(NSObject):
    @objc.python_method
    def install_menu(self):
        bar = AppKit.NSStatusBar.systemStatusBar()
        image = AppKit.NSImage.alloc().initWithContentsOfFile_(
            str(bundle.resource('web', 'static', 'tray.png')))
        if not image or not image.isValid():
            raise RuntimeError('菜单栏图标无法加载')
        image.setSize_((18, 18))
        image.setTemplate_(False)
        self.status = bar.statusItemWithLength_(AppKit.NSSquareStatusItemLength)
        button = self.status.button()
        button.setImage_(image)
        button.setToolTip_('SpeakNatural')
        menu = AppKit.NSMenu.alloc().initWithTitle_('SpeakNatural')
        for title, action in [('打开学习界面', 'learn:'), ('设置', 'settings:'),
                              ('检查更新', 'updates:'), ('查看运行日志', 'logs:'),
                              ('退出 SpeakNatural', 'quitApp:')]:
            if action == 'quitApp:':
                menu.addItem_(AppKit.NSMenuItem.separatorItem())
            entry = menu.addItemWithTitle_action_keyEquivalent_(title, action, '')
            entry.setTarget_(self)
        self.status.setMenu_(menu)
        self.status.setVisible_(True)
        if not button.image() or not self.status.isVisible():
            raise RuntimeError('菜单栏未能显示图标')
        print(f'猫头鹰菜单已创建，共 {menu.numberOfItems()} 项（含分隔线）')
        self.performSelector_withObject_afterDelay_('verifyMenu:', None, 1.0)

    def verifyMenu_(self, sender):
        button = self.status.button()
        window = button.window()
        visible = bool(window and window.isVisible() and window.screen() and not button.isHidden())
        print(f'猫头鹰菜单栏窗口可见状态 {visible}，图像尺寸 {button.image().size()}')
        if not visible:
            alert('菜单栏图标暂时不可见，请检查菜单栏可用空间。可再次双击应用打开学习界面。')

    def applicationDidFinishLaunching_(self, notification):
        try:
            self.install_menu()
        except Exception:
            traceback.print_exc()
            alert('无法显示猫头鹰菜单。仍可重新双击打开页面，从设置退出。')
        self.timer = NSTimer.scheduledTimerWithTimeInterval_target_selector_userInfo_repeats_(
            0.2, self, 'checkService:', None, True)
        self.thread.start()

    def applicationShouldHandleReopen_hasVisibleWindows_(self, app, visible):
        print('收到再次打开请求')
        self.show_page('')
        return True

    @objc.python_method
    def show_page(self, suffix):
        if not self.server.started:
            self.pending = suffix
            return
        self.pending = None
        runtime.open_page(self.url + suffix)

    def checkService_(self, timer):
        if not self.thread.is_alive():
            timer.invalidate()
            app = AppKit.NSApplication.sharedApplication()
            app.stop_(None)
            # 定时器不属于输入事件，投递应用内事件让主循环立即处理停止请求。
            event = AppKit.NSEvent.otherEventWithType_location_modifierFlags_timestamp_windowNumber_context_subtype_data1_data2_(
                AppKit.NSApplicationDefined, (0, 0), 0, 0, 0, None, 0, 0, 0)
            app.postEvent_atStart_(event, True)
        elif self.pending is not None and self.server.started:
            self.show_page(self.pending)

    def learn_(self, sender):
        self.show_page('')

    def settings_(self, sender):
        self.show_page('/?panel=settings')

    def updates_(self, sender):
        self.show_page('/?panel=updates')

    def logs_(self, sender):
        open_log()

    def quitApp_(self, sender):
        self.server.should_exit = True


def serve(server, url):
    app = AppKit.NSApplication.sharedApplication()
    app.setActivationPolicy_(AppKit.NSApplicationActivationPolicyAccessory)
    delegate = SpeakNaturalDelegate.alloc().init()
    delegate.server = server
    delegate.url = url
    delegate.pending = '/'
    failed = []

    def run():
        try:
            server.run()
        except BaseException as exc:
            failed.append(exc)

    delegate.thread = threading.Thread(target=run, name='本机服务')
    app.setDelegate_(delegate)
    try:
        app.run()
    finally:
        server.should_exit = True
        if delegate.thread.ident is not None:
            delegate.thread.join()
        if getattr(delegate, 'status', None):
            AppKit.NSStatusBar.systemStatusBar().removeStatusItem_(delegate.status)
        app.setDelegate_(None)
    if failed:
        raise RuntimeError('本机服务启动失败') from failed[0]
