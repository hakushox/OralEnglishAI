"""隔离临时笔记库，禁止真实模型和用户数据。"""
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient
from web import notebook, runtime, chrome_host, store
from web.server import app


class NotebookTests(unittest.TestCase):
    def setUp(self):
        folder = self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(patch.object(runtime,'SAVE_DIR',Path(folder)))
        self.words = self.enterContext(patch.object(store,'load_words',return_value=[]))
        self.note = dict(type='save',text='hold on',kind='短语',sentence='Please hold on.',page='Title',
                         url='https://example.org/test?token=private#here')
        self.client = TestClient(app,base_url='http://127.0.0.1:8790')
        self.headers = {'origin':'http://127.0.0.1:8790','x-speaknatural':runtime.INSTANCE}

    def test_open_local_learning(self):
        with patch.dict('os.environ', {'SPEAKNATURAL_PORT':'8766'}), patch('subprocess.Popen') as launch, \
                patch.object(runtime,'probe',return_value={'product':'SpeakNatural'}):
            (runtime.SAVE_DIR/'web-8766.port').write_text('8766',encoding='ascii')
            self.assertEqual(chrome_host.translate({'type':'open','port':123})['port'],8766)
            launch.assert_not_called()

    def test_open_app_only_fixed_path(self):
        with patch('web.chrome_host.sys.platform','darwin'), patch.object(Path,'is_dir',return_value=True), \
                patch('subprocess.run') as launch:
            self.assertTrue(chrome_host.translate({'type':'desktop','url':'https://example.org'})['ok'])
            launch.assert_called_once_with(['/usr/bin/open','/Applications/SpeakNatural.app'],check=True,timeout=8)

    def test_no_review_change_on_append(self):
        notebook.save(self.note)
        with notebook.database() as db:
            db.execute("UPDATE notes SET due='2030-11-11',depth=3,revision=9")
        result=chrome_host.translate(dict(self.note,type='append',sentence='Wait, hold on a moment.'))
        self.assertTrue(result['added'])
        with notebook.database() as db:
            row=db.execute('SELECT due,depth,revision FROM notes').fetchone()
            self.assertEqual(tuple(row),('2030-11-11',3,9))
        self.assertNotIn('private',str(notebook.recent(dict(filter='recent',url='https://example.org'))))

    def test_storage(self):
        self.assertEqual(self.client.post('/api/notebook/list').status_code,403)
        self.assertFalse(chrome_host.translate(dict(self.note,type='saved'))['saved'])
        self.assertFalse(chrome_host.translate(dict(self.note,type='append'))['ok'])
        self.assertTrue(chrome_host.translate(self.note)['added'])
        self.assertFalse(chrome_host.translate(self.note)['added'])
        self.assertTrue(chrome_host.translate(dict(self.note,type='saved'))['known'])
        self.assertFalse(notebook.save(dict(self.note,url='https://example.org/other'))['added'])
        self.assertEqual(notebook.save(dict(self.note,sentence='Can you hold on?'))['today'],2)
        rows = self.client.post('/api/notebook/list',headers=self.headers).json()['items']
        self.assertEqual(len(rows),1)
        self.assertEqual(rows[0]['depth'],1)
        self.assertEqual(len(notebook.recent(dict(filter='today',url='https://example.org'))['items']),2)
        self.assertNotIn('private',str(rows))
        self.assertEqual(len(rows[0]['examples']),2)
        notebook.remove(rows[0])
        self.assertEqual(notebook.listing()['items'],[])

    def test_previous(self):
        self.words.return_value=[dict(word='Hold on',usage='等一下')]
        self.assertTrue(notebook.save(self.note)['previous'])
        self.assertEqual(notebook.listing()['items'][0]['depth'],2)

    def test_review(self):
        notebook.save(self.note)
        req={'id':1}
        with patch.object(notebook,'generate') as model:
            for depth in (1,2,3,3):
                model.return_value=({'questions':[f'情境 {i} 轮 {model.call_count}' for i in range(depth)]},'测试')
                result=notebook.review(req)
                self.assertEqual(len(result['questions']),depth)
                self.assertFalse(notebook.review(req)['ok'])
                model.return_value=({'feedback':'考虑语气','passed':False},'测试')
                submission=dict(req,revision=result['revision'],answers=['答']*depth)
                self.assertEqual(notebook.review(submission)['depth'],min(depth+1,3))
                self.assertFalse(notebook.review(submission)['ok'])
