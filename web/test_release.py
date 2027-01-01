"""发行版入口、用户授权和安装包校验。只用本机临时目录及模拟响应。"""
import hashlib
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import httpx
from fastapi.testclient import TestClient

from web import runtime, stt, updates
from web.server import app


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.folder = Path(self.temp.name)
        self.enterContext(patch.object(runtime, 'SAVE_DIR', self.folder))
        self.client = TestClient(app, base_url='http://127.0.0.1:8790')
        self.addCleanup(self.client.close)
        self.headers = {'origin': 'http://127.0.0.1:8790', 'x-speaknatural': runtime.INSTANCE}

    def test_practice_notes_follow_completed_rounds(self):
        for rounds in (1, 2, 4, 8):
            history = [{'role': 'system', 'content': '分析'}]
            for i in range(rounds):
                history.extend([{'role':'user', 'content':f'疑问{i}'},
                                {'role':'assistant', 'content':f'分析{i}'}])
            with patch('web.server._threads', return_value={'practice':history}), \
                    patch('web.server.engine.answer', return_value=('笔记', '来源')) as answer, \
                    patch('web.server.store.add_note', return_value=True):
                result = self.client.post('/api/practice/save-note', json={'revised':'Hi'}).json()
                self.assertTrue(result['ok'])
                if rounds == 1:
                    answer.assert_not_called()
                    self.assertEqual(result['note'], '分析0')
                else:
                    messages = answer.call_args.args[0]
                    self.assertEqual(messages[:-1], history)
                    self.assertIn(f'{rounds} 轮', messages[-1]['content'])
                    self.assertIn({2:'首次批改', 4:'独立的追问', 8:'按知识点分组'}[rounds],
                                  messages[-1]['content'])

    def test_voice_requires_consent(self):
        with patch.object(stt, 'warm') as warm, patch.object(stt, 'get_model') as load, \
                patch('web.setup.detect', return_value=None), patch('web.setup.credentials.providers', return_value=([], {})):
            self.assertEqual('idle', self.client.get('/api/env').json()['stt']['phase'])
            self.assertFalse(self.client.post('/api/transcribe', files={'audio': ('a.webm', b'ab')}).json()['ok'])
            for endpoint in ('voice/enable', 'exit', 'model/install', 'update/install'):
                self.assertEqual(403, self.client.post('/api/' + endpoint, json={}).status_code)
            warm.assert_not_called()
            load.assert_not_called()
            self.assertTrue(self.client.post('/api/voice/enable', headers=self.headers).json()['ok'])
            warm.assert_called_once()

    def test_mac_open_page(self):
        url = 'http://127.0.0.1:8790/'
        with patch.object(runtime.sys, 'platform', 'darwin'), patch.object(runtime.bundle, 'installed', return_value=True), \
                patch.object(runtime.subprocess, 'run') as launch, patch('web.desktop.alert') as alert:
            self.assertTrue(runtime.open_page(url))
            launch.assert_called_once_with(['/usr/bin/open', url], check=True, timeout=8)
            launch.side_effect = OSError()
            self.assertFalse(runtime.open_page(url))
            self.assertIn(url, alert.call_args.args[0])

    def test_no_second_instance(self):
        with patch.object(runtime, 'SAVE_DIR', self.folder), patch.object(runtime, 'probe', return_value=None):
            with runtime.single_instance(8790, lambda port: port) as first:
                self.assertEqual(8790, first)
                with patch.object(runtime, 'probe', return_value=runtime.info()), \
                        patch.object(runtime.webbrowser, 'open') as launch:
                    with runtime.single_instance(8790, lambda port: port) as other:
                        self.assertIsNone(other)
                    launch.assert_called_once_with('http://127.0.0.1:8790/')
            with runtime.single_instance(8790, lambda port: port) as fresh:
                self.assertEqual(8790, fresh)

    def test_browser_switch_confirmation(self):
        from web import desktop
        with patch.object(runtime,'desktop_mode',True), patch.object(runtime,'probe',return_value=None):
            browser = runtime.single_instance(8790,lambda port:port)
            browser.__enter__()
            self.addCleanup(browser.__exit__,None,None,None)
            service=dict(runtime.info(),desktop=False)
            with patch.object(runtime,'probe',return_value=service), patch.object(desktop,'confirm_switch',return_value=False), \
                    patch.object(runtime.httpx,'Client') as request:
                with runtime.single_instance(8790,lambda port:port) as second:
                    self.assertIsNone(second)
                request.assert_not_called()

    def test_switch_rechecks_and_relocks(self):
        from web import desktop
        with patch.object(runtime,'desktop_mode',True), patch.object(runtime,'probe',return_value=None) as probe:
            browser=runtime.single_instance(8790,lambda port:port)
            browser.__enter__()
            service=dict(runtime.info(),desktop=False)
            probe.side_effect=[service,service,None]
            with patch.object(desktop,'confirm_switch',return_value=True), patch.object(runtime.httpx,'Client') as client:
                def exit_old(url,headers):
                    self.assertEqual(url,'http://127.0.0.1:8790/api/exit')
                    browser.__exit__(None,None,None)
                    return Mock(json=lambda:{'ok':True})
                client.return_value.__enter__.return_value.post.side_effect=exit_old
                with runtime.single_instance(8790,lambda port:port) as second:
                    self.assertEqual(second,8790)

    def test_reader_connection(self):
        from web import reader_bridge,chrome_host
        self.assertEqual(self.client.post('/api/reader/connect').status_code,403)
        with patch.object(runtime,'desktop_mode',True), patch.object(reader_bridge,'connect',return_value=True):
            self.assertTrue(self.client.post('/api/reader/connect',headers=self.headers).json()['ok'])
        with patch('web.bundle.installed',return_value=True), patch.object(reader_bridge,'launch') as launch:
            self.assertEqual(chrome_host.translate({'type':'open'}),{'ok':True})
            launch.assert_called_once_with(learning=True)
        self.assertEqual(reader_bridge.native_main(['chrome-extension://wrong/']),1)
        with patch.object(runtime,'activate') as wake,patch.object(runtime,'learning',False):
            self.client.post('/api/activate?learning=true',headers=self.headers)
            wake.assert_called_once()
            self.assertTrue(runtime.learning)

    def test_reader_registration_isolated(self):
        from web import reader_bridge,chrome_host,bundle
        import json
        exe=self.folder/'SpeakNatural'
        exe.touch()
        with patch('web.reader_bridge.sys.platform','darwin'), patch('web.reader_bridge.sys.executable',str(exe)), \
                patch.object(Path,'home',return_value=self.folder), patch.object(bundle,'installed',return_value=True), \
                patch('web.reader_bridge.subprocess.Popen'):
            self.assertFalse(reader_bridge.connect(refresh=True))
            self.assertTrue(reader_bridge.connect())
            config=next(self.folder.rglob(chrome_host.HOST+'.json'))
            self.assertEqual(json.loads(config.read_text())['allowed_origins'],[chrome_host.ORIGIN])
            self.assertTrue((self.folder/'ChromeExtension'/'reader.js').is_file())
            self.assertTrue(reader_bridge.connect(refresh=True))
            config.write_text('{}')
            self.assertFalse(reader_bridge.connect(refresh=True))
            self.assertEqual(config.read_text(),'{}')

    def test_desktop_activation(self):
        with patch.object(runtime, 'activate') as activate:
            self.assertEqual(403, self.client.post('/api/activate').status_code)
            activate.assert_not_called()
            self.assertTrue(self.client.post('/api/activate', headers=self.headers).json()['ok'])
            activate.assert_called_once_with()

    def test_desktop_reopen_without_browser(self):
        with patch.object(runtime, 'SAVE_DIR', self.folder), patch.object(runtime, 'probe', return_value=None):
            with runtime.single_instance(8790, lambda port: port):
                with patch.object(runtime, 'probe', return_value=dict(runtime.info(), desktop=True)), \
                        patch.object(runtime.httpx, 'Client') as client, patch.object(runtime, 'open_page') as launch:
                    with runtime.single_instance(8790, lambda port: port) as other:
                        self.assertIsNone(other)
                    launch.assert_not_called()
                    client.return_value.__enter__.return_value.post.assert_called_once_with(
                        'http://127.0.0.1:8790/api/activate', headers={
                            'Origin': 'http://127.0.0.1:8790', 'X-SpeakNatural': runtime.INSTANCE})

    def test_desktop_close_stops_server(self):
        import sys
        import threading
        from web import desktop
        stopped = threading.Event()

        class Server:
            started = False
            should_exit = False

            def run(self):
                self.started = True
                while not self.should_exit:
                    threading.Event().wait(0.01)
                stopped.set()

        engine = Mock()
        engine.settings = {}
        class Handlers(list):
            def __iadd__(self, handler):
                self.append(handler)
                return self

        closing = Handlers()
        engine.create_window.return_value.events.closing = closing
        server = Server()

        def close(*args, **kwargs):
            self.assertTrue(server.started)
            closing[0]()
            self.assertTrue(stopped.wait(1))

        engine.start.side_effect = close
        with patch.dict(sys.modules, webview=engine), patch.object(desktop, 'check_engine'), \
                patch.object(runtime, 'open_page') as launch:
            desktop.serve(server, 'http://127.0.0.1:8790')
            launch.assert_not_called()
            self.assertIsNone(runtime.activate)
            self.assertTrue(stopped.is_set())

    def test_local_model_discovery(self):
        from web import models
        rows = [{'name': n} for n in ('qwen3.5:4b', 'qwen3.5:4b-mlx', 'my-vector', 'custom', 'remote:cloud')]
        tags = Mock()
        tags.json.return_value = {'models': rows}
        def caps(name, digest):
            return ('embedding',) if name == 'my-vector' else ('completion',)
        with patch.object(models.httpx, 'get', return_value=tags), patch.object(models, 'capabilities', caps), \
                patch.object(models.platform, 'machine', return_value='arm64'), \
                patch.object(models.platform, 'system', return_value='Darwin') as system:
            self.assertEqual(list(models.discover()), ['qwen3.5:4b-mlx', 'qwen3.5:4b', 'custom'])
            self.assertEqual(models.default_model(), 'qwen3.5:4b-mlx')
            system.return_value = 'Windows'
            self.assertEqual(models.default_model(), 'qwen3.5:4b')
            self.assertEqual(next(iter(models.discover())), 'qwen3.5:4b')

    def test_model_preferences(self):
        from web import models
        catalog = {'a': (), 'b': (), 'c': ()}
        with patch.object(runtime, 'SAVE_DIR', self.folder), patch('web.setup.detect', return_value=catalog):
            def save(module, name):
                return self.client.post('/api/model/select', headers=self.headers,
                                        json={'module': module, 'name': name}).json()['ok']
            self.assertTrue(save('default', 'b'))
            self.assertTrue(save('practice', 'c'))
            self.assertFalse(save('practice', 'missing'))
            self.assertFalse(save('unknown', 'a'))
            prefs = models.preferences()
            self.assertEqual(models.choose(catalog, prefs, 'practice'), 'c')
            self.assertEqual(models.choose(catalog, prefs, 'chat'), 'b')
            self.assertEqual(models.choose({'a': (), 'b': ()}, prefs, 'practice'), 'b')
            self.assertTrue(save('practice', ''))
            self.assertEqual(models.choose(catalog, models.preferences(), 'practice'), 'b')

    def test_credentials_never_echoed(self):
        from web import credentials
        values = {}
        vault = Mock()
        vault.get_password.side_effect = lambda service, name: values.get(name)
        vault.set_password.side_effect = lambda service, name, raw: values.update({name: raw})
        vault.delete_password.side_effect = lambda service, name: values.pop(name)
        with patch.object(credentials, 'vault', return_value=vault), patch('web.setup.detect', return_value={}), \
                patch.object(runtime, 'SAVE_DIR', self.folder):
            for name in credentials.NAMES:
                payload = {'provider': name, 'key': 'example-only-not-a-key', 'account': 'a' * 32}
                url = '/api/cloud/credentials'
                self.assertEqual(self.client.post(url, json=payload).status_code, 403)
                result = self.client.post(url, headers=self.headers, json=payload)
                self.assertTrue(result.json()['ok'])
                vault.get_password.reset_mock()
                env = self.client.get('/api/env')
                vault.get_password.assert_not_called()
                self.assertEqual(env.json()['cloud'][name], 'saved')
                credentials._marker(name).unlink()
                self.assertTrue(credentials.change({'provider':name, 'restore':True})['ok'])
                self.assertTrue(credentials.revision(name))
                self.assertNotIn(payload['key'], env.text + result.text)
                self.assertNotIn(payload['account'], env.text + result.text)
                self.assertTrue(self.client.post(url, headers=self.headers,
                                json={'provider': name, 'remove': True}).json()['ok'])
                self.assertNotIn(name, values)
            vault.set_password.side_effect = RuntimeError()
            self.assertFalse(self.client.post(url, headers=self.headers, json=payload).json()['ok'])
            self.assertFalse(list(self.folder.iterdir()))

    def test_correction_diagnostics(self):
        from web import engine, models
        with patch.object(engine, '_combos', return_value=[]), patch.object(models, 'discover') as discover, \
                patch.object(runtime, 'SAVE_DIR', self.folder), patch.object(engine.local, 'chat') as chat:
            def error():
                return list(engine.stream_correction('She like dogs.'))[-1]['error']
            discover.return_value = None
            self.assertIn('无法连接', error())
            discover.return_value = {}
            self.assertIn('未检测到', error())
            discover.return_value = {'plain': ('completion',)}
            chat.return_value = [{'message': {'content': '{"minimal":"hello"}'}}]
            self.assertIn('未按格式', error())
            self.assertNotIn('think', chat.call_args.kwargs)
            chat.side_effect = RuntimeError('不应该回显')
            self.assertIn('调用失败', error())

    def test_invalid_grades_never_advance_or_overwrite(self):
        from web import server
        quiz = {'word':'test', 'questions':[{'question':'Q', 'answer_hint':'secret'}],
                'i':0, 'wrong':0, 'transcript':[]}
        with patch.object(server, '_quiz', quiz), patch('web.server.engine.answer') as answer, \
                patch('web.server.store.set_proficiency') as save:
            answer.return_value = ({'result':'unclear'}, 'test')
            response = self.client.post('/api/word/quiz/answer', json={'answer':'a'}).json()
            self.assertEqual(response['result'], 'retry')
            self.assertNotIn('secret', str(response))
            self.assertEqual((quiz['i'], quiz['wrong'], quiz['transcript']), (0, 0, []))
            self.client.post('/api/word/quiz/skip')
            answer.return_value = ({'proficiency': 10, 'issue':'超出范围'}, 'test')
            self.assertFalse(self.client.post('/api/word/quiz/finish').json()['ok'])
            save.assert_not_called()
            self.assertTrue(quiz['transcript'])
            answer.return_value = ({'proficiency': 2, 'issue':'搭配'}, 'test')
            self.assertTrue(self.client.post('/api/word/quiz/finish').json()['ok'])
            save.assert_called_once_with('test', 2, '搭配')

    def test_interrupted_analyses_cannot_be_saved(self):
        broken = [{'delta':'残缺'}, {'warn':'回答中断'}]
        with patch('web.server.engine.stream_answer', return_value=broken), \
                patch('web.server.engine.answer') as summarize:
            for route, body, save in [
                ('word/analyze', {'word':'test'}, 'word/save-note'),
                ('parse/analyze', {'sentence':'Hello.'}, 'parse/save'),
                ('practice/why', {'draft':'a', 'revised':'b'}, 'practice/save-note'),
                ('chat/send', {'messages':[{'role':'user','content':'问题'}]}, 'chat/save')]:
                body['page'] = 'interrupted'
                self.assertIn('回答中断', self.client.post('/api/' + route, json=body).text)
                self.assertFalse(self.client.post('/api/' + save, json=body).json()['ok'])
            summarize.assert_not_called()


    def test_routes_and_strict_local(self):
        from web import engine, routing
        url = '/api/model/routing'
        config = {'mode':'local', 'modules':{'chat':'cloud'}, 'cloud':{}}
        self.assertEqual(403, self.client.post(url, json=config).status_code)
        self.assertFalse(self.client.post(url, headers=self.headers, json=dict(config, mode='bad')).json()['ok'])
        self.assertFalse(self.client.post(url, headers=self.headers, json=dict(config, cloud={'chat':'bad'})).json()['ok'])
        self.assertTrue(self.client.post(url, headers=self.headers, json=config).json()['ok'])
        with patch.object(engine, 'stream_cloud') as cloud, patch.object(engine, 'stream_local', return_value=[{'error':'不可用'}]), \
                patch('web.server.tts.synthesize') as online:
            for module in routing.MODULES:
                self.assertIn('error', list(engine.stream_answer([], module=module))[0])
                self.assertTrue(self.client.post('/api/tts', json={'text':'x','module':module}).json()['device_only'])
            self.assertIn('error', list(engine.stream_correction('x'))[0])
            cloud.assert_not_called()
            online.assert_not_called()
        routing.path().write_text('{', encoding='utf8')
        self.assertEqual(routing.plan('word')[0], (True,))

    def test_cloud_only_never_falls_back(self):
        from web import engine, routing
        self.assertTrue(routing.save({'mode':'cloud','modules':{},'cloud':{}}))
        with patch.object(engine, '_combos', return_value=[]), patch.object(engine, 'stream_local') as local:
            self.assertIn('密钥', list(engine.stream_correction('x', local_first=True))[0]['error'])
            self.assertIn('密钥', list(engine.stream_answer([]))[0]['error'])
            self.assertIn('密钥', self.client.post('/api/lookup', json={'word':'word'}).json()['msg'])
            local.assert_not_called()

    def test_shared_tools_use_calling_module(self):
        from web import routing
        self.assertTrue(routing.save({'mode':'custom', 'modules':{'parse':'local','archive':'cloud'}, 'cloud':{}}))
        with patch('web.server.store.recent_md', return_value=['one','two']), \
                patch('web.engine.stream_local', return_value=[{'delta':'本机'}]), \
                patch('web.engine.stream_cloud', return_value=[{'delta':'云端'}]):
            for module, value in [('archive','云端'), ('parse','本机')]:
                payload = {'module':module, 'word':'hello'}
                self.assertIn(value, self.client.post('/api/parse/review', json=payload).text)
                self.assertEqual(value, self.client.post('/api/lookup', json=payload).json()['def'])

    def test_module_target_and_reason(self):
        from web import engine, routing
        model = routing.cloud_options()['groq'][0]
        self.assertTrue(routing.save({'mode':'custom','modules':{'chat':'cloud','word':'local','parse':'local_first'},
                                      'cloud':{'default':'cloudflare','chat':'groq/'+model}}))
        self.assertEqual(routing.plan('word'), ((True,), ''))
        self.assertEqual(routing.plan('parse'), ((True, False), 'cloudflare'))
        self.assertEqual(routing.plan('chat'), ((False,), 'groq/'+model))
        self.assertEqual(routing.plan('archive'), ((False, True), 'cloudflare'))
        chosen, other = Mock(), Mock()
        chosen.chat.completions.with_raw_response.create.side_effect = RuntimeError()
        with patch.object(engine, '_combos', return_value=[('groq', chosen, model), ('groq', other, 'other')]), \
                patch.object(engine, 'stream_local', return_value=[{'source':'本地 / test'}, {'delta':'ok'}]):
            self.assertIn('error', list(engine.stream_answer([], module='chat'))[0])
            chosen.chat.completions.with_raw_response.create.assert_called_once()
            other.chat.completions.with_raw_response.create.assert_not_called()
            self.assertIn('切换：', list(engine.stream_answer([], module='archive'))[0]['source'])

    def test_structured_fallback_label(self):
        from web import engine
        with patch.object(engine, '_combos', return_value=[]), \
                patch.object(engine, 'stream_local', return_value=[{'source':'本地 / 4b'},
                    {'delta':'{"minimal":"ok","natural":"ok"}'}]):
            result, = engine.stream_correction('ok')
            self.assertIn('无可用云端密钥', result['source'])
            self.assertEqual('ok', result['delta'])

    def test_stable_release_only(self):
        self.assertIsNone(updates.select_release({'tag_name': 'v1.3.8'}, 'win32'))
        self.assertIsNone(updates.select_release({'tag_name': 'v' + updates.VERSION}, 'darwin'))
        for platform, suffix in [('darwin', 'macOS-arm64.dmg'), ('win32', 'Windows-x64.exe')]:
            name = 'SpeakNatural-v99.0.0-' + suffix
            asset = {'name': name, 'size': 3, 'digest': 'sha256:' + 'a'*64,
                     'browser_download_url': f'https://github.com/{updates.REPO}/releases/download/v99.0.0/{name}'}
            release = {'tag_name':'v99.0.0', 'assets':[asset]}
            self.assertEqual(name, updates.select_release(release, platform)['name'])
            for invalid in [{'digest':None}, {'browser_download_url':'https://example.org'}, {'size':0}]:
                with self.assertRaises(ValueError):
                    updates.select_release(dict(release, assets=[dict(asset, **invalid)]), platform)

    def test_verify_download(self):
        url = 'https://github.com/example'
        asset = dict(url=url, size=3, digest=hashlib.sha256(b'abc').hexdigest())
        for index, data in enumerate((b'abc', b'xyz', b'ab', b'abcd')):
            target = self.folder / str(index)
            with patch.object(httpx, 'stream') as stream:
                stream.return_value.__enter__.return_value = httpx.Response(
                    200, content=data, request=httpx.Request('GET', url))
                if not index:
                    updates.download(asset, target)
                    self.assertEqual(data, target.read_bytes())
                else:
                    with self.assertRaises(ValueError):
                        updates.download(asset, target)
