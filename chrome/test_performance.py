"""浏览器回归，隔离页面与本机通信。"""
import unittest
from pathlib import Path
from . import test_widget


class SchedulingTests(unittest.TestCase):
    harness = test_widget.WidgetTests.harness
    reveal = harness.reveal
    tool = harness.tool
    setUp = test_widget.WidgetTests.setUp

    @classmethod
    def setUpClass(cls):
        cls.harness.setUpClass()

    @classmethod
    def tearDownClass(cls):
        cls.harness.tearDownClass()

    def test_close(self):
        p = self.page
        p.wait_for_selector('footer a > span')
        self.tool('单词本')
        pos = p.evaluate("""()=>{
          const b=toolbox.querySelector('[aria-label="关闭单词本"]');
          const r=b.getBoundingClientRect();
          return [r.x+r.width/2,r.y+r.height/2];
        }""")
        p.mouse.click(*pos)
        p.wait_for_function("!toolbox.querySelector('.excerpts')")
        self.tool('单词本')
        p.mouse.click(500,500)
        self.assertFalse(p.evaluate("!!toolbox.querySelector('.excerpts')"))
        self.tool('随手记')
        p.mouse.click(500,500)
        self.assertTrue(p.evaluate("!!toolbox.querySelector('.writing')"))

    def test_background(self):
        p = self.page
        p.wait_for_selector('footer a > span')
        p.evaluate("""()=>{
          window.hide=flag=>{
            Object.defineProperty(document,'hidden',{value:flag,configurable:true});
            document.dispatchEvent(new Event('visibilitychange'));
          };
          hide(true);
          document.querySelector('#end').firstChild.data='Changed text';
        }""")
        p.wait_for_timeout(250)
        self.assertNotIn('Changed text', p.evaluate('sent'))
        p.evaluate('hide(false)')
        p.wait_for_function("sent.includes('Changed text') && document.querySelector('#end > span')")
        self.assertEqual(p.evaluate("sent.filter(t=>t==='Repeated text').length"),1)

    def test_scheduling(self):
        p = self.page
        p.goto((Path(__file__).parent/'extension'/'manifest.json').resolve().as_uri())
        p.evaluate("""()=>{
          window.calls=[];window.ports={};window.live=0;window.store={};
          window.chrome={storage:{local:{get:async()=>store,set:async data=>Object.assign(store,data)}},
            runtime:{id:'test',onMessage:{addListener(f){window.notify=f}},
            onConnect:{addListener(f){window.attach=f}},
            connectNative(){
              let finish;live++;
              return {onDisconnect:{addListener(){}},disconnect(){live--;},
                onMessage:{addListener(f){finish=f}},
                postMessage({texts:[t]}){calls.push(t);ports[t]=()=>finish({translations:[t]});}};
            }}};
          window.tab=(text,mode='local',lookup=false)=>{
            let send,drop;
            attach({sender:{id:'test',tab:{},frameId:0,url:'https://example.org'},name:'reader',
              onMessage:{addListener(f){send=f}},onDisconnect:{addListener(f){drop=f}},postMessage(){}});
            send({texts:[text],mode,lookup});
            return {send,drop};
          };
        }""")
        p.add_script_tag(content=(Path(__file__).parent/'extension'/'worker.js').read_text())
        result=p.evaluate("""()=>{
          tab('first');tab('cancelled').send({cancelPage:true});const hidden=tab('hidden');hidden.send({hidden:true});
          const next=tab('next','follow');tab('word','local',true);
          tab('remote','cloud');tab('closed').drop();
          ports.first();ports.word();next.drop();
          const before=[...calls];hidden.send({hidden:false});
          return [before,calls];
        }""")
        self.assertEqual(result,[['first','remote','word','next'],['first','remote','word','next','hidden']])

        p.evaluate("""()=>{
          ports.remote();ports.hidden();
          for(let i=0;i<15;i++){tab('test'+i);ports['test'+i]();}
        }""")
        self.assertEqual(p.evaluate('live'),1)
        reminders=p.evaluate("""async()=>{
          const request=()=>new Promise(done=>notify({note:{type:'reminder'}},
            {id:'test',tab:{},frameId:0,url:'https://example.org'},r=>done(r.show)));
          return Promise.all([request(),request()]);
        }""")
        self.assertEqual(reminders,[True,False])

    def test_retry_short(self):
        p = self.page
        p.wait_for_selector('footer a > span')
        p.evaluate("""()=>{
          action({action:'stop'},{id:'test'},()=>{});
          window.batches=[];
          document.body.innerHTML='<nav>'+Array.from({length:24},(_,i)=>'<a href="#">Link '+i+'</a>').join(' ')+'</nav>';
          chrome.runtime.connect=()=>{
            let reply;
            return {onDisconnect:{addListener(){}},onMessage:{addListener(f){reply=f}},disconnect(){},
              postMessage({texts}){batches.push(texts.length);
                setTimeout(()=>reply(texts.length>8?{error:'译文格式不完整'}:{translations:texts.map(t=>'译文')}),5);}};
          };
          action({action:'go',mode:'local',scope:'full'},{id:'test'},()=>{});
        }""")
        p.wait_for_function("document.querySelectorAll('nav a > span').length===24")
        self.assertEqual(p.evaluate('batches'),[8,16,4,4,4,4])
