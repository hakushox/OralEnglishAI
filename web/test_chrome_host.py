"""只用模拟模型检查扩展通信、段落对应和本地限制。"""
import io
import json
import struct
import unittest
from unittest.mock import patch

from web import chrome_host, engine, routing


class ReaderTests(unittest.TestCase):
    def setUp(self):
        marker = patch('web.credentials.revision', return_value='模拟已启用')
        marker.start()
        self.addCleanup(marker.stop)

    def test_unconfigured(self):
        with patch('web.credentials.revision', return_value=''), patch('web.credentials.vault') as vault, \
                patch.object(routing, 'plan', return_value=((False, True), '')), \
                patch.object(engine, 'stream_cloud') as cloud, \
                patch.object(engine, 'stream_local', return_value=[{'delta':'{"p0":"你好"}'}]):
            self.assertFalse(chrome_host.translate({'type':'status'})['cloud'])
            self.assertIn('密钥', chrome_host.translate({'mode':'cloud','texts':['Hi']})['error'])
            self.assertEqual(chrome_host.translate({'mode':'follow','texts':['Hi']})['translations'], ['你好'])
            cloud.assert_not_called()
            vault.assert_not_called()

    def test_only_enabled_providers_and_revocation(self):
        from web import credentials
        from web.cloud_service import CloudSession
        session = CloudSession()
        with patch.object(credentials, 'vault') as vault, patch.object(credentials, 'revision') as version:
            version.return_value = ''
            self.assertEqual(list(session.groups('groq')), [])
            vault.assert_not_called()
            vault.return_value.get_password.return_value = '["example-not-a-key",""]'
            version.return_value = '第一次授权'
            self.assertTrue(list(session.groups('groq')))
            version.return_value = ''
            self.assertEqual(list(session.groups('groq')), [])
            vault.return_value.get_password.assert_called_once()

    def test_sentence_speech(self):
        import tempfile
        from pathlib import Path
        from unittest.mock import Mock
        from web import runtime
        from web.cloud_service import CloudSession
        request = dict(type='speech', text='Try this sentence.', mode='follow')
        client = Mock()
        create = client.with_options.return_value.audio.speech.create
        create.return_value.content = b'RIFF0000WAVE' + bytes(600000)
        resolve = Mock(return_value=([{'client':client}], {}))
        session = CloudSession(resolve)
        with tempfile.TemporaryDirectory() as folder, patch.object(runtime,'SAVE_DIR',Path(folder)), \
                patch.object(routing,'plan',return_value=((True,),'')) as plan:
            self.assertTrue(chrome_host.translate(request,session)['device'])
            plan.return_value=((False, True),'')
            self.assertTrue(chrome_host.translate(dict(request,mode='local'),session)['device'])
            resolve.assert_not_called()
            self.assertFalse(chrome_host.translate(request,session)['cached'])
            self.assertTrue(chrome_host.translate(request,session)['cached'])
            create.assert_called_once()
            raw=json.dumps(request).encode()
            out=io.BytesIO()
            chrome_host.serve(io.BytesIO(struct.pack('=I',len(raw))+raw),out)
            out.seek(0)
            def frame():
                size,=struct.unpack('=I',out.read(4))
                self.assertLess(size,1048576)
                return json.loads(out.read(size))
            self.assertGreater(len(frame()['chunk']+frame()['audio']),720000)
            create.side_effect=RuntimeError()
            with patch('web.tts.synthesize',return_value=(b'ID3'+bytes(150),[])) as edge:
                other=dict(request,text='Another sentence.')
                self.assertEqual(chrome_host.translate(other,session)['source'],'Edge TTS')
                self.assertTrue(chrome_host.translate(other,session)['cached'])
                edge.assert_awaited_once_with(other['text'])
                self.assertEqual(create.call_count,2)

    def test_edge_speech_routes(self):
        from pathlib import Path
        import tempfile
        from web import runtime
        with tempfile.TemporaryDirectory() as folder, patch.object(runtime,'SAVE_DIR',Path(folder)), \
                patch.object(routing,'plan',return_value=((True,),'')) as plan, \
                patch('web.credentials.vault') as vault, patch('web.credentials.revision') as rev, \
                patch('web.tts.synthesize',return_value=(b'ID3'+bytes(150),[])) as edge:
            word=dict(type='pronounce',text='lay out',mode='follow')
            self.assertTrue(chrome_host.translate(word)['device'])
            plan.return_value=((False,True),'')
            self.assertTrue(chrome_host.translate(dict(word,mode='local'))['device'])
            edge.assert_not_awaited()
            self.assertEqual(chrome_host.translate(word)['source'],'Edge TTS')
            self.assertTrue(chrome_host.translate(word)['cached'])
            edge.assert_awaited_once_with(word['text'])
            rev.assert_not_called()
            rev.return_value=''
            line=dict(word,type='speech',text='What happened?')
            self.assertEqual(chrome_host.translate(line)['source'],'Edge TTS')
            edge.return_value=(None,[])
            self.assertTrue(chrome_host.translate(dict(line,text='Try again.'))['device'])
            vault.assert_not_called()
            plan.return_value=((True,),'')
            self.assertTrue(chrome_host.translate(line)['device'])
            self.assertEqual(edge.await_count,3)

    def test_message(self):
        payload = b'{"type":"ping"}'
        packet = struct.pack('=I', len(payload)) + payload
        out = io.BytesIO()
        chrome_host.serve(io.BytesIO(packet * 2), out)
        out.seek(0)
        for _ in range(2):
            size, = struct.unpack('=I', out.read(4))
            self.assertEqual(json.loads(out.read(size)), {'ready': True})

    def test_limits(self):
        for req in ({}, {'mode': 'local', 'texts': ['x'*4501]}, {'mode': 'other', 'texts': ['hi']}):
            with self.assertRaises(ValueError):
                chrome_host.translate(req)

    def test_order_and_local(self):
        events = [{'source':'本地'}, {'delta':'{"p1":"乙","p0":"甲"}'}]
        with patch.object(engine, 'stream_local', return_value=events), patch.object(engine, 'stream_cloud') as cloud:
            result = chrome_host.translate({'mode':'local', 'texts':['one','two']})
            self.assertEqual(result['translations'], ['甲','乙'])
            cloud.assert_not_called()

    def test_incomplete_cloud(self):
        with patch.object(routing, 'plan', return_value=((False,), 'groq')) as plan, \
                patch.object(engine, 'stream_local') as local, \
                patch.object(engine, 'stream_cloud', return_value=[{'delta':'{"p0":"甲"}'}]):
            result = chrome_host.translate({'mode':'follow', 'texts':['one','two']})
            self.assertIn('error', result)
            plan.assert_called_once_with('chat')
            local.assert_not_called()

    def test_permission_denied_once(self):
        from web.cloud_service import CloudSession
        from web import credentials
        request = {'mode': 'follow', 'texts': ['Hello']}
        session = CloudSession()
        with patch.object(credentials, 'vault') as vault, \
                patch.object(routing, 'plan', return_value=((False,), 'groq')), \
                patch.object(engine, 'stream_local') as local:
            vault.return_value.get_password.side_effect = PermissionError()
            for _ in range(3):
                response = chrome_host.translate(request, session)
                self.assertTrue(response['cloudBlocked'])
                self.assertIn('授权', response['error'])
            chrome_host.translate(dict(request, cloudBlocked=True), CloudSession())
            vault.return_value.get_password.assert_called_once()
            local.assert_not_called()

    def test_smart_denied_local(self):
        from web.cloud_service import CloudSession
        from web import credentials
        with patch.object(credentials, 'vault') as vault, \
                patch.object(routing, 'plan', return_value=((False, True), '')), \
                patch.object(engine, 'stream_local', return_value=[{'delta':'{"p0":"你好"}'}]):
            vault.return_value.get_password.side_effect = PermissionError()
            result = chrome_host.translate({'mode':'follow', 'texts':['Hi']}, CloudSession())
            self.assertEqual(result['translations'], ['你好'])
            self.assertTrue(result['cloudBlocked'])
            vault.return_value.get_password.assert_called_once()

    def test_shared_client(self):
        from web.cloud_service import CloudSession
        from unittest.mock import Mock
        resolve = Mock(return_value=([dict(name='groq', client=Mock(), models=['test'])], {'groq':'saved'}))
        session = CloudSession(resolve)
        with patch.object(routing, 'plan', return_value=((False,), 'groq')), \
                patch.object(engine, '_stream_clients', return_value=[{'delta':'{"p0":"你好"}'}]):
            for _ in range(4):
                result = chrome_host.translate({'mode':'follow','texts':['Hi']}, session)
                self.assertEqual(result['translations'], ['你好'])
            resolve.assert_called_once_with(only='groq')

    def test_cloud_respects_desktop_local_limit(self):
        with patch.object(routing, 'plan', return_value=((True,), '')), \
                patch.object(engine, 'stream_cloud') as cloud, patch.object(engine, 'stream_local') as local:
            result = chrome_host.translate({'mode':'cloud', 'texts':['Hello']})
            self.assertIn('仅允许本地', result['error'])
            cloud.assert_not_called()
            local.assert_not_called()

    def test_cloud_never_falls_back(self):
        with patch.object(routing, 'plan', return_value=((True, False), 'groq')), \
                patch.object(engine, 'stream_cloud', return_value=[{'error':'额度不足'}]) as cloud, \
                patch.object(engine, 'stream_local') as local:
            result = chrome_host.translate({'mode':'cloud', 'texts':['Hello']})
            self.assertEqual(result['error'], '额度不足')
            self.assertEqual(cloud.call_args.kwargs['target'], 'groq')
            local.assert_not_called()
