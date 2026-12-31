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
                patch('web.setup.detect', return_value=False):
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
