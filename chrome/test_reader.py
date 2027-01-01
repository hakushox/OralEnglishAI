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
          window.sent = []; window.notes=[];
          window.batches = [];
          const attach = Element.prototype.attachShadow;
          Element.prototype.attachShadow = function(opts){
            const root=attach.call(this,opts);
            if(this.style.position==='fixed') window.toolbox=root;
            return root;
          };
          window.chrome = {runtime:{id:'test',sendMessage:async ({note})=>{
            notes.push(note);
            if(note.type==='recent')return {ok:true,items:window.oldNotes||[],total:0,today:0};
            if(note.type==='saved')return {ok:true,saved:!!window.preSaved};
            return {ok:true,added:true,pageCount:1,today:1};
          },onMessage:{addListener(f){window.action=f}},
            connect(){
              let reply;
              return {onDisconnect:{addListener(){}}, onMessage:{addListener(f){reply=f}},
                disconnect(){}, postMessage(m){
                  batches.push(m.texts); sent.push(...m.texts);
                  setTimeout(()=>reply({translations:m.texts.map(t=>m.lookup?'示例译文\\n搭配 · hold on\\n例句 · Hold on.\\n用法 · 口语':'示例译文'),source:'测试'}),window.delay || 5);
                }};
            }},storage:{local:{async get(){return {}},set(){}}}};
        }""")
        page.evaluate((Path(__file__).parent/'extension'/'owl.js').read_text(encoding='utf8'))
        page.evaluate((Path(__file__).parent/'extension'/'reader.js').read_text(encoding='utf8'))
        self.start('full')

    def start(self, scope):
        self.page.evaluate("""scope=>action({action:'go',mode:'local',scope},{id:'test'},()=>{})""", scope)

    def test_inline_links_scope_and_reuse(self):
        p = self.page
        p.wait_for_selector('footer a > span')
        self.assertCountEqual(p.evaluate('sent'), ['I can read this.', 'Repeated text','Done','Learn English'])
        p.click('#sentence a')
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


    def test_hover_switch_and_return(self):
        p = self.page
        p.wait_for_selector('footer a > span')
        p.evaluate("""() => {
          document.body.insertAdjacentHTML('afterbegin', `<style>
           nav section { position:absolute;top:42px;visibility:hidden }
           nav div:hover section { visibility:visible }
           nav div {display:inline-block;padding:8px}
          </style><nav><div id="a">Partners<section><a href="#">Industry partnerships</a></section></div>
          <div id="b">Study<section><a href="#"><div>Study overview</div></a></section></div></nav>`);
        }""")
        p.hover('#a')
        p.wait_for_selector('#a a > span')
        p.hover('#b')
        self.assertFalse(p.locator('#a a > span').is_visible())
        p.wait_for_selector('#b a > span')
        p.mouse.move(800,600)
        p.wait_for_selector('#b a > span',state='detached')
        p.hover('#a')
        p.wait_for_selector('#a a > span')
        self.assertEqual(p.evaluate("sent.filter(x=>x==='Industry partnerships').length"),1)

    def test_late_menu_and_batches(self):
        p = self.page
        p.wait_for_selector('footer a > span')
        p.evaluate("""() => {
          window.delay = 350;
          document.body.insertAdjacentHTML('afterbegin','<nav>'+Array.from({length:16},(_,i)=>
            '<a href="#">Option '+i+'</a>').join(' ')+'</nav>');
        }""")
        p.wait_for_function("sent.includes('Option 0')")
        p.evaluate("document.querySelector('nav').style.visibility='hidden'")
        p.wait_for_timeout(500)
        self.assertEqual(p.locator('nav a > span').count(),0)
        p.evaluate("document.querySelector('nav').style.visibility='visible'")
        p.wait_for_function("document.querySelectorAll('nav a > span').length===16")
        self.assertEqual(p.evaluate("batches.filter(b=>b.some(t=>t.startsWith('Option '))).map(b=>b.length)"),[8,8])

    def test_pick_only(self):
        p = self.page
        p.wait_for_selector('footer a > span')
        click=self.tool
        click('划词')
        p.locator('p').first.dblclick(position={'x':15,'y':8})
        p.wait_for_function("toolbox.textContent.includes('Save')")
        p.wait_for_function("sent.includes('Repeated') && toolbox.textContent.includes('示例译文')")
        self.assertEqual(p.evaluate("sent.filter(t=>t==='Repeated').length"),1)
        click('Save')
        p.wait_for_function("toolbox.textContent.includes('Saved')")
        self.assertEqual(p.evaluate("notes.at(-1).sentence"),'Repeated text')
        click('')
        p.evaluate("""document.body.insertAdjacentHTML('afterbegin','<p id="new">Unique wording here</p>')""")
        p.locator('#new').dblclick(position={'x':15,'y':8})
        p.wait_for_function("sent.includes('Unique') && toolbox.textContent.includes('示例译文')")
        self.assertFalse(p.evaluate("sent.includes('Unique wording here')"))
        click('划词')
        click('')
        p.wait_for_selector('#new > span')

    def reveal(self):
        self.page.mouse.move(*self.page.evaluate("""()=>{
          const r=toolbox.querySelector('canvas').getBoundingClientRect();
          return [r.x+r.width/2,r.y+r.height/2];
        }"""))

    def tool(self,label):
        p=self.page
        if p.evaluate("label=>[...toolbox.querySelectorAll('.rail button')].some(b=>b.textContent===label)",label):
            self.reveal()
        pos=p.evaluate("""label=>{
          const b=[...toolbox.querySelectorAll('button')].find(b=>b.textContent===label);
          const r=b.getBoundingClientRect();
          return [r.x+r.width/2,r.y+r.height/2];
        }""",label)
        p.mouse.click(*pos)

    def test_saved_context_and_highlight(self):
        p=self.page
        p.wait_for_selector('footer a > span')
        p.evaluate('window.preSaved=true')
        self.tool('划词')
        p.locator('p').first.dblclick(position={'x':15,'y':8})
        p.wait_for_function("toolbox.textContent.includes('Saved')")
        self.assertEqual(p.evaluate("[...CSS.highlights.get('sn-context')][0].toString()"),'Repeated text')
        self.assertEqual(p.evaluate("[...CSS.highlights.get('sn-term')][0].toString()"),'Repeated')
        self.assertFalse(p.evaluate("!!toolbox.querySelector('select')"))
        p.mouse.click(400,450)
        p.wait_for_timeout(1200)
        self.assertFalse(p.evaluate("notes.some(n=>n.type!=='saved')"))
        p.locator('p').first.dblclick(position={'x':15,'y':8})
        p.wait_for_function("notes.some(n=>n.type==='append')")
        p.wait_for_function("sent.includes('Repeated') && toolbox.textContent.includes('示例译文')")
        self.assertEqual(p.evaluate("sent.filter(t=>t==='Repeated').length"),1)

    def test_button_hover_and_notes(self):
        p=self.page
        p.wait_for_selector('footer a > span')
        self.tool('划词')
        p.evaluate("""document.body.insertAdjacentHTML('afterbegin','<button id="locked" style="user-select:none">Apply now</button>')""")
        p.wait_for_selector('#locked > span')
        p.hover('#locked',position={'x':12,'y':9})
        p.keyboard.down('Shift')
        p.wait_for_function("notes.some(n=>n.text==='Apply' && n.sentence==='Apply now')")
        p.keyboard.up('Shift')
        self.assertFalse(p.evaluate("notes.some(n=>n.type!=='saved')"))
        self.tool('笔记本')
        p.wait_for_function("toolbox.textContent.includes('暂无收录')")
        self.tool('今日')
        self.assertEqual(p.evaluate('notes.at(-1).filter'),'today')

    def test_hover_word_and_close(self):
        p=self.page
        p.wait_for_selector('footer a > span')
        self.tool('⌄')
        self.tool('指向划词')
        p.evaluate("""document.body.insertAdjacentHTML('afterbegin','<a style="user-select:none;font-size:20px" id="link">Please lay out your plan</a>')""")
        p.wait_for_selector('#link > span')
        p.hover('#link',position={'x':60,'y':9})
        p.wait_for_function("notes.some(n=>n.text==='lay')")
        self.assertIn('原文搭配lay out',p.evaluate('toolbox.textContent'))
        p.wait_for_function("toolbox.querySelector('strong').parentElement.hidden")
        self.assertEqual(p.evaluate("sent.filter(t=>t==='lay').length"),1)

    def test_fold_and_poses(self):
        p=self.page
        p.wait_for_selector('footer a > span')
        pose=lambda:p.evaluate("toolbox.querySelector('canvas').dataset.pose")
        self.assertEqual(pose(),'read')
        self.assertTrue(p.evaluate("toolbox.querySelector('.rail').offsetWidth<52"))
        self.reveal()
        self.assertTrue(p.evaluate("toolbox.querySelector('.rail').innerText.includes('全文翻译中')"))
        self.tool('划词')
        self.assertEqual(pose(),'study')
        self.tool('')
        self.assertEqual(pose(),'inspect')
        self.tool('划词')
        self.assertEqual(pose(),'idle')
        p.mouse.move(200,200)
        p.wait_for_function("toolbox.querySelector('.rail').offsetWidth<52")

    def test_repeat_pending_and_tail(self):
        p=self.page
        p.wait_for_selector('footer a > span')
        self.tool('划词')
        p.evaluate('window.delay=600')
        for _ in range(2):
            p.locator('p').first.dblclick(position={'x':15,'y':8})
            p.wait_for_timeout(80)
        p.wait_for_function("toolbox.textContent.includes('示例译文')")
        p.wait_for_timeout(150)
        self.assertEqual(p.evaluate("sent.filter(x=>x==='Repeated').length"),1)
        self.assertTrue(p.evaluate("""()=>{
          const tail=toolbox.querySelector('i').getBoundingClientRect();
          const card=toolbox.querySelector('strong').parentElement.getBoundingClientRect();
          const owl=toolbox.querySelector('canvas').getBoundingClientRect();
          return tail.left<card.right && tail.right>card.right+10 && tail.right<owl.left;
        }"""))

    def test_invalidated(self):
        p=self.page
        errors=[]
        p.on('pageerror',lambda exc:errors.append(str(exc)))
        p.wait_for_selector('footer a > span')
        p.evaluate("chrome.runtime.id=undefined")
        self.tool('划词')
        p.wait_for_function("document.body.innerText.includes('请刷新此页')")
        self.assertFalse(p.evaluate('toolbox.host.isConnected'))
        self.assertEqual(errors,[])

    def test_old_note_details(self):
        p=self.page
        p.wait_for_selector('footer a > span')
        p.evaluate("window.oldNotes=[{title:'hold on',meaning:'稍等',sentence:'Please hold on.',day:'2026-12-31'}]")
        self.tool('笔记本')
        p.wait_for_function("!!toolbox.querySelector('details')")
        p.evaluate("toolbox.querySelector('details').open=true")
        self.tool('补充解释')
        p.wait_for_function("notes.some(n=>n.type==='enrich' && n.sentence==='Please hold on.')")
        self.assertIn('用法 · 口语',p.evaluate("toolbox.querySelector('details').innerText"))
        self.assertEqual(p.evaluate("getComputedStyle(toolbox.querySelector('details small')).fontSize"),'10px')

    def test_slow_lookup(self):
        p=self.page
        p.wait_for_selector('footer a > span')
        self.tool('')
        self.tool('划词')
        p.evaluate('window.delay=3200')
        p.locator('p').first.dblclick(position={'x':15,'y':8})
        p.wait_for_function("toolbox.querySelector('strong').parentElement.innerText.includes('示例译文')")
        self.assertFalse(p.evaluate("toolbox.querySelector('strong').parentElement.hidden"))

    def test_brief_cache_save(self):
        p=self.page
        p.wait_for_selector('footer a > span')
        self.tool('划词')
        p.evaluate("""()=>{
          const node=[...document.querySelectorAll('p')].find(el=>el.firstChild.textContent.trim()==='Repeated text').firstChild;
          getSelection().setBaseAndExtent(node,0,node,13);
          window.delay=220;
        }""")
        p.keyboard.up('ArrowRight')
        p.wait_for_function("toolbox.textContent.includes('示例译文')")
        self.tool('更多解释')
        self.tool('Save')
        p.wait_for_function("notes.some(n=>n.type==='enrich' && n.meaning.includes('例句 · Hold on.'))")
        self.assertEqual(p.evaluate("sent.filter(x=>x==='Repeated text').length"),2)

    def test_owl_and_more(self):
        p=self.page
        p.wait_for_selector('footer a > span')
        start=p.evaluate("toolbox.querySelector('canvas').toDataURL()")
        self.tool('划词')
        p.locator('p').first.dblclick(position={'x':15,'y':8})
        self.tool('更多解释')
        p.wait_for_function("sent.includes('Repeated') && toolbox.textContent.includes('示例译文')")
        self.assertIn('例句 · Hold on.',p.evaluate('toolbox.textContent'))
        self.tool('收起')
        self.tool('更多解释')
        p.wait_for_timeout(480)
        self.assertEqual(p.evaluate("sent.filter(x=>x==='Repeated').length"),1)
        self.assertNotEqual(start,p.evaluate("toolbox.querySelector('canvas').toDataURL()"))
        self.assertFalse(p.evaluate("notes.some(n=>n.type==='append'||n.type==='save')"))
        self.tool('•••')
        self.tool('打开软件 ↗')
        self.assertEqual(p.evaluate("notes.at(-1).type"),'desktop')

    def test_partial_word_and_phrase(self):
        p=self.page
        p.wait_for_selector('footer a > span')
        p.evaluate("""document.body.insertAdjacentHTML('afterbegin','<p id="story">First line. Please hold on. Last line.</p>')""")
        p.wait_for_selector('#story > span')
        self.tool('划词')
        p.locator('#story').click()
        p.evaluate("""()=>{
          const node=document.querySelector('#story').firstChild;
          getSelection().setBaseAndExtent(node,19,node,22);
        }""")
        p.keyboard.up('ArrowRight')
        p.wait_for_function("notes.at(-1)?.text==='hold'")
        self.assertIn('保留原选区',p.evaluate('toolbox.textContent'))
        p.wait_for_function("sent.includes('hold')")
        p.locator('#story').dblclick(position={'x':130,'y':8})
        p.evaluate("""()=>{
          const node=document.querySelector('#story').firstChild;
          getSelection().setBaseAndExtent(node,19,node,23);
        }""")
        p.keyboard.up('ArrowRight')
        p.wait_for_function("toolbox.textContent.includes('hold on')")
        pos=p.evaluate("""()=>{
          const r=[...toolbox.querySelectorAll('button')].find(b=>b.textContent==='Save').getBoundingClientRect();
          return [r.x+r.width/2,r.y+r.height/2];
        }""")
        p.mouse.click(*pos)
        p.wait_for_function("notes.some(n=>n.type==='save')")
        self.assertEqual(p.evaluate('notes.at(-1).sentence'),'Please hold on.')

    def test_learning_center(self):
        p = self.page
        folder = Path(__file__).resolve().parents[1]/'web'/'static'
        p.set_content((folder/'index.html').read_text(encoding='utf8'))
        p.evaluate("""() => {
          window.$=s=>document.querySelector(s);
          window.esc=t=>t;
          window.localAction=async(path,data)=>path.endsWith('list') ?
            {ok:true,today:'2026-01-01',items:[{id:1,title:'inhibit',kind:'单词',depth:1,due:'2026-01-01',
              examples:[{sentence:'Fear can inhibit growth.',site:'https://example.org/',page:'文摘',day:'2026-01-01'}]}]} :
            data.answers ? {ok:true,feedback:'用法准确',passed:true,depth:1,due:'2026-01-03'} :
            {ok:true,questions:['适合这个语境吗？'],revision:1};
        }""")
        p.add_script_tag(content=(folder/'notebook.js').read_text(encoding='utf8'))
        p.locator('[data-view=archive]').click()
        p.locator('#reading-start').click()
        p.locator('#reading textarea').fill('适合')
        p.locator('[data-reading=submit]').click()
        self.assertIn('用法准确',p.locator('#reading-round').inner_text())

    def test_tools_do_not_translate(self):
        p = self.page
        p.evaluate("""() => {
          action({action:'stop'},{id:'test'},()=>{});
          sent.length=0;
          action({action:'tools',mode:'local',scope:'full'},{id:'test'},()=>{});
        }""")
        p.wait_for_timeout(300)
        self.assertEqual(p.evaluate('sent'),[])
        self.assertTrue(p.evaluate("toolbox.textContent.includes('划词')"))

    def test_popup_locked(self):
        p = self.page
        folder = Path(__file__).parent/'extension'
        p.set_content((folder/'popup.html').read_text(encoding='utf8'))
        p.evaluate("""() => {
          window.chrome={
            tabs:{query:async()=>[{id:1,url:'https://example.org'}],sendMessage:async()=>null},
            runtime:{sendNativeMessage:async()=>({cloud:false,reason:'尚未启用密钥'})},
            storage:{local:{get:async()=>({mode:'cloud'})}},
            scripting:{executeScript:async()=>{}}
          };
        }""")
        p.add_script_tag(content=(folder/'popup.js').read_text(encoding='utf8'))
        p.wait_for_selector('#go:enabled')
        self.assertTrue(p.locator('#cloud').is_disabled())
        self.assertEqual(p.locator('#local').get_attribute('aria-pressed'),'true')
        self.assertNotIn('划词',''.join(p.locator('button').all_text_contents()))
        self.assertEqual(p.locator('#go').inner_text(),'全文翻译')

    def test_site_cache(self):
        p = self.page
        # 使用空白本地文件页提供安全上下文，消息和存储均为模拟。
        p.goto((Path(__file__).parent/'extension'/'manifest.json').resolve().as_uri())
        p.evaluate("""() => {
          window.store = {'navigation:https://example.org':{}};
          window.calls = [];
          window.chrome={runtime:{
            id:'test',onMessage:{addListener(){}},onConnect:{addListener(f){window.connect=f}},
            connectNative(){return {
              onDisconnect:{addListener(){}},onMessage:{addListener(f){window.answer=f}},
              postMessage(m){calls.push(m.texts); answer({translations:m.texts.map(t=>'译'+t)})}
            }}
          },storage:{local:{get:async()=>store,set:async data=>Object.assign(store,data)}}};
        }""")
        p.add_script_tag(content=(Path(__file__).parent/'extension'/'worker.js').read_text(encoding='utf8'))
        result = p.evaluate("""async()=>{
          const replies=[];
          connect({name:'reader',sender:{id:'test',tab:{},frameId:0,url:'https://example.org/'},
            onDisconnect:{addListener(){}},onMessage:{addListener(f){window.translate=f}},
            postMessage(m){replies.push(m.translations)}});
          await translate({mode:'local',texts:['Menu','First'],navigation:[0]});
          await writes;
          await translate({mode:'local',texts:['Menu','Next'],navigation:[0]});
          await translate({mode:'local',texts:['Menu'],navigation:[0]});
          return {calls,replies};
        }""")
        self.assertEqual(result['calls'],[['Menu','First'],['Next']])
        self.assertEqual(result['replies'],[['译Menu','译First'],['译Menu','译Next'],['译Menu']])

if __name__ == '__main__':
    unittest.main()
