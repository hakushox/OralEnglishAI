"""运行方式见 chrome/README.md。用可重复的模拟翻译测页面行为，不碰个人浏览器或密钥。"""
from pathlib import Path
import unittest

from playwright.sync_api import sync_playwright


class ReaderPageTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pw = sync_playwright().start()
        cls.browser = cls.pw.chromium.launch(channel='chrome', headless=True)

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.pw.stop()

    def setUp(self):
        self.page = page = self.browser.new_page()
        self.addCleanup(page.close)
        page.set_default_timeout(4500)
        page.set_content("""<main><div id="sentence">I can <a href="#end">read</a> this.</div>
            <p>Repeated text</p><p>Repeated text</p>
            <p hidden>Hidden content</p><div contenteditable="true">Private draft</div>
            <form><label>Private label</label></form><p id="end">Done</p></main>
            <footer><a href="#">Learn English</a></footer>""")
        page.evaluate("""() => {
          window.sent = [];
          window.chrome = {runtime:{id:'test',onMessage:{addListener(f){window.action=f}},
            connect(){
              let reply;
              return {onDisconnect:{addListener(){}}, onMessage:{addListener(f){reply=f}},
                disconnect(){}, postMessage(m){
                  sent.push(...m.texts);
                  setTimeout(()=>reply({translations:m.texts.map(t=>'示例译文'),source:'测试'}),5);
                }};
            }},storage:{local:{async get(){return {}},set(){}}}};
        }""")
        page.evaluate((Path(__file__).parent/'extension'/'reader.js').read_text(encoding='utf8'))
        self.start('full')

    def start(self, scope):
        self.page.evaluate("""scope=>action({action:'go',mode:'local',scope},{id:'test'},()=>{})""", scope)

    def test_inline_links_scope_and_reuse(self):
        p = self.page
        p.wait_for_selector('footer a > span')
        self.assertCountEqual(p.evaluate('sent'), ['I can read this.', 'Repeated text','Done','Learn English'])
        p.click('#sentence a')
        self.start('article')
        p.wait_for_selector('#sentence > span')
        self.assertEqual(p.locator('footer a > span').count(), 0)
        self.start('full')
        p.wait_for_selector('footer a > span')
        self.assertEqual(p.evaluate('sent.length'), 4)
        self.assertEqual(p.locator('#sentence a').inner_text(), 'read')

    def test_long_text_and_changes(self):
        p = self.page
        p.wait_for_selector('#sentence > span')
        p.evaluate("""() => {
          document.querySelector('p[hidden]').hidden=false;
          document.querySelector('#sentence a').textContent='translate';
          const para=document.createElement('p');
          para.id='long';
          para.textContent='First sentence. '.repeat(300)+'Last words.';
          document.querySelector('main').append(para);
        }""")
        p.wait_for_selector('#long > span', state='attached')
        p.wait_for_function("sent.includes('I can translate this.') && sent.includes('Hidden content')")
        self.assertTrue(p.evaluate("sent.every(t=>t.length<=4500) && sent.some(t=>t.endsWith('Last words.'))"))
        self.assertEqual(p.locator('#sentence > span').count(), 1)
        self.assertEqual(p.locator('#sentence a > span').count(), 0)


    def test_menu_links_and_sensitive_fields(self):
        p = self.page
        p.evaluate('''() => {
          document.querySelector('footer').innerHTML =
            '<p><small><span><a>Privacy</a></span> <span><a>Terms</a></span></small></p>';
          document.querySelector('main').insertAdjacentHTML('beforeend',
            '<p translate="no">Sensitive text</p><p><code>Ignore this code</code></p>');
        }''')
        p.wait_for_function("sent.includes('Privacy') && sent.includes('Terms')")
        self.assertFalse(p.evaluate("sent.some(t=>/Sensitive|Ignore|Private|Hidden/.test(t))"))
        p.wait_for_function("document.querySelectorAll('footer a > span').length===2")
        self.assertEqual(p.locator('footer p > span').count(), 0)


if __name__ == '__main__':
    unittest.main()
