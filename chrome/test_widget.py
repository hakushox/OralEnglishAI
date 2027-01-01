"""验证单词本、自动浮窗和本地随手记，仅使用隔离浏览器和模拟存储。"""
from pathlib import Path
import unittest

if __package__:
    from . import test_reader
else:
    import test_reader


class WidgetTests(unittest.TestCase):
    harness = test_reader.ReaderPageTests
    reveal = harness.reveal
    tool = harness.tool

    @classmethod
    def setUpClass(cls):
        cls.harness.setUpClass()

    @classmethod
    def tearDownClass(cls):
        cls.harness.tearDownClass()

    def setUp(self):
        scenario = self.harness()
        self.addCleanup(scenario.doCleanups)
        scenario.setUp()
        self.page = scenario.page
        self.page.evaluate((Path(__file__).parent/'extension'/'memo.js').read_text(encoding='utf8'))

    def test_idle_auto(self):
        p=self.page
        p.wait_for_selector('footer a > span')
        p.evaluate("""()=>{
          action({action:'stop'},{id:'test'},()=>{});
          sent.length=notes.length=0;
          window.scans=0;
          window.IntersectionObserver=class extends IntersectionObserver{
            constructor(...args){super(...args);scans++;}
          };
        }""")
        p.evaluate("showReadingOwl()")
        self.assertTrue(p.evaluate("toolbox.host.isConnected && toolbox.querySelector('canvas').dataset.pose==='idle'"))
        self.assertEqual(p.evaluate("[scans,sent.length,notes.length]"),[0,0,0])
        self.tool('')
        p.wait_for_selector('footer a > span')
        self.assertEqual(p.evaluate('scans'),1)
        p.evaluate("""()=>{
          action({action:'stop'},{id:'test'},()=>{});
          chrome.storage.local.get=async()=>({['hide:'+location.origin]:true});
        }""")
        p.evaluate("showReadingOwl()")
        self.assertFalse(p.evaluate("toolbox.host.isConnected"))

    def test_memo(self):
        p=self.page
        p.wait_for_selector('footer a > span')
        p.evaluate("""()=>{
          window.store={'memo:old':{id:'memo:old',time:Date.now()-9*86400000,body:'往日记录',url:'https://example.org',title:'旅行'}};
          chrome.storage.local={get:async()=>({...store}),set:async o=>Object.assign(store,o),remove:async k=>[k].flat().forEach(key=>delete store[key])};
        }""")
        self.tool('随手记')
        p.wait_for_function("toolbox.activeElement?.tagName==='TEXTAREA'")
        p.keyboard.insert_text('Arduino 临时记录')
        p.wait_for_function("toolbox.textContent.includes('已保存')")
        self.tool('×')
        self.tool('随手记')
        p.wait_for_function("toolbox.querySelector('article')?.innerText.includes('Arduino')")
        self.assertFalse(p.evaluate("toolbox.textContent.includes('往日记录')"))
        self.tool('置顶')
        p.wait_for_function("toolbox.textContent.includes('取消置顶')")
        self.tool('删除')
        self.tool('撤销')
        p.wait_for_function("toolbox.querySelector('article')?.innerText.includes('Arduino')")
        self.tool('搜索')
        p.keyboard.insert_text('旅行')
        p.wait_for_function("toolbox.textContent.includes('往日记录')")
        self.assertEqual(p.evaluate('notes.length'),0)
        with p.expect_download() as export:
            self.tool('导出')
        data=export.value.path().read_text(encoding='utf-8-sig')
        self.assertIn('往日记录',data)
        self.assertIn('Arduino 临时记录',data)
        p.evaluate("store.dock={right:true}")
        self.tool('清空')
        p.wait_for_function("Object.keys(store).length===1 && store.dock.right")
        self.tool('撤销')
        p.wait_for_function("Object.keys(store).length===3 && store['memo:old']")

    def test_excerpt_speech(self):
        p=self.page
        p.wait_for_selector('footer a > span')
        p.evaluate("""()=>{
          window.oldNotes=[{title:'lay out',meaning:'阐述\\n搭配 · lay out a plan 说明计划\\n例句 · Let me lay out the options. 我来说明。\\n用法 · 有条理地说明。',sentence:'Please lay out your plan.',site:'https://example.org/test',day:'2027-01-01'}];
          window.spoken=[];
          window.SpeechSynthesisUtterance=class{constructor(text){this.text=text;}};
          speechSynthesis.getVoices=()=>[{localService:true,lang:'en-US'}];
          speechSynthesis.speak=s=>{spoken.push(s.text);s.onend();};
        }""")
        self.tool('单词本')
        p.wait_for_function("toolbox.querySelector('details')")
        self.assertIn('阐述',p.evaluate("toolbox.querySelector('summary').innerText"))
        self.tool('朗读')
        self.assertEqual(p.evaluate('spoken'),['lay out'])
        p.evaluate("toolbox.querySelector('details').open=true")
        self.assertEqual(p.evaluate("toolbox.querySelector('details a').hostname"),'example.org')
        self.assertEqual(p.evaluate("toolbox.querySelectorAll('details button').length"),2)
    def test_online_reading(self):
        p=self.page
        p.wait_for_selector('footer a > span')
        p.evaluate("""()=>{
          action({action:'stop'},{id:'test'},()=>{});
          action({action:'tools',mode:'follow'},{id:'test'},()=>{});
          window.oldNotes=[{title:'lay out',meaning:'阐述',sentence:'Please lay out your plan.',day:'2027-01-01'}];
          window.calls=[];
          const send=chrome.runtime.sendMessage;
          chrome.runtime.sendMessage=async m=>{
            if(m.note.type!=='speech')return send(m);
            calls.push(m.note);
            return {audio:'SUQz',source:m.note.sentence?'Groq · Orpheus':'Edge TTS'};
          };
          window.AudioContext=class{
            async resume(){}
            async decodeAudioData(data){return data;}
            createBufferSource(){return {connect(){},start(){this.onended();}};}
          };
        }""")
        self.tool('单词本')
        p.wait_for_function("toolbox.querySelector('details')")
        self.tool('朗读')
        p.wait_for_function("calls.length===1")
        self.assertFalse(p.evaluate("calls[0].sentence"))
        self.assertEqual(p.evaluate("calls[0].text"),'lay out')
        p.evaluate("toolbox.querySelector('details').open=true")
        x,y=p.evaluate("""()=>{
          const b=toolbox.querySelector('details button');
          b.scrollIntoView({block:'center'});
          const r=b.getBoundingClientRect();
          return [r.x+r.width/2,r.y+r.height/2];
        }""")
        p.mouse.click(x,y)
        p.wait_for_function("calls.length===2")
        self.assertTrue(p.evaluate("calls[1].sentence"))
        self.assertEqual(p.evaluate("calls[1].text"),'Please lay out your plan.')

    def test_auto_permission(self):
        p=self.page
        folder=Path(__file__).parent/'extension'
        p.set_content((folder/'popup.html').read_text(encoding='utf8'))
        p.evaluate("""()=>{
          window.scripts=[];
          window.chrome={
            tabs:{query:async()=>[{id:1,url:'https://example.org'}],sendMessage:async()=>null},
            runtime:{sendNativeMessage:async()=>({cloud:false})},
            permissions:{contains:async()=>false,request:async()=>true,remove:async()=>true},
            storage:{local:{get:async()=>({})}},
            scripting:{getRegisteredContentScripts:async()=>scripts,
              registerContentScripts:async items=>scripts.push(...items),
              unregisterContentScripts:async()=>scripts.length=0,
              executeScript:async()=>{}}
          };
        }""")
        p.add_script_tag(content=(folder/'popup.js').read_text(encoding='utf8'))
        p.check('#auto')
        p.wait_for_function("scripts.length===1")
        self.assertEqual(p.evaluate("scripts[0].js"),['owl.js','memo.js','reader.js','auto.js'])
        p.uncheck('#auto')
        p.wait_for_function("scripts.length===0")


if __name__ == '__main__':
    unittest.main()
