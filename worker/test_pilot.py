"""仅使用合成数据，禁止连接上游。"""
import json
import os
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient
from worker.src.main import app, parse


class PilotTests(unittest.TestCase):
    def setUp(self):
        app.state.recent = []
        self.enterContext(patch.dict(os.environ, {'PILOT_MOCK':'1','PILOT_TOKEN':'x'*32}, clear=True))
        self.client = self.enterContext(TestClient(app))
        self.headers = {'Authorization':'Bearer '+'x'*32}

    def post(self, texts):
        return self.client.post('/translate', headers=self.headers, json={'texts':texts})

    def test_private(self):
        r = self.client.post('/translate')
        self.assertEqual(r.status_code, 401)
        self.assertEqual(r.headers['WWW-Authenticate'], 'Bearer')
        self.assertEqual(self.post(['Hello']).json(),dict(source='模拟响应', translations=['模拟译文']))
        del os.environ['PILOT_MOCK']
        self.assertEqual(self.post(['Hello']).status_code,503)

    def test_limits(self):
        for bad in [[],[' '],['a']*17,['x'*4501],[3]]:
            self.assertEqual(self.post(bad).status_code,400)
        self.assertEqual(self.post(['x'*25000]).status_code,413)
        for _ in range(6):
            self.assertEqual(self.post(['Hi']).status_code,200)
        self.assertEqual(self.post(['Hi']).status_code,429)

    def test_output(self):
        def wrap(data):
            return {'choices':[{'finish_reason':'stop','message':{'content':json.dumps(data)}}]}
        self.assertEqual(parse(wrap({'p1':'乙','p0':'甲'}),2),['甲','乙'])
        for bad in [{'p0':''},{'p1':'多余'},{'p0':34}]:
            with self.assertRaises((KeyError,ValueError)):
                parse(wrap(bad),1)

    def test_upstream_status(self):
        import httpx
        os.environ.update(PILOT_MOCK='0', GROQ_API_KEY='私密测试值')
        for status, code, expected, detail in [
            (307, None, 502, '重定向'),
            (401, None, 502, '密钥验证失败'),
            (403, None, 502, '拒绝访问'),
            (400, 'model_decommissioned', 502, '模型不存在'),
            (404, 'model_not_found', 502, '模型不存在'),
            (400, 'json_validate_failed', 502, '有效的 JSON'),
            (400, '未知错误', 502, '请求参数'),
            (429, None, 429, '限流'),
            (503, None, 502, '上游 HTTP 503'),
            (504, None, 504, '请求超时'),
        ]:
            body = {'error': {'code':code, 'message':'不应回显的原文 私密测试值'}}
            with self.subTest(status=status, code=code), patch.object(
                    httpx.AsyncClient, 'post', return_value=httpx.Response(status, json=body)):
                r = self.post(['不应回显的原文'])
                self.assertEqual(r.status_code, expected)
                self.assertIn(detail, r.json()['detail'])
                for forbidden in ['不应回显的原文','私密测试值','未知错误','x'*32]:
                    self.assertNotIn(forbidden, r.text)

    def test_invalid_response(self):
        from worker.src.main import translations
        from fastapi import HTTPException
        for body, detail in [('非公开正文','有效的 JSON'), ('{"choices":[]}', '译文格式')]:
            with self.assertRaises(HTTPException) as caught:
                translations(200, body, 1)
            self.assertEqual(caught.exception.status_code, 502)
            self.assertIn(detail, caught.exception.detail)
            self.assertNotIn(body, caught.exception.detail)

    def test_connection(self):
        import httpx
        os.environ.update(PILOT_MOCK='0', GROQ_API_KEY='dummy')
        for error, expected in [(httpx.ConnectError,502),(httpx.ReadTimeout,504)]:
            with patch.object(httpx.AsyncClient, 'post', side_effect=error('不可回显')):
                r = self.post(['Hello'])
                self.assertEqual(r.status_code, expected)
                self.assertNotIn('不可回显', r.text)

    def test_worker_fetch(self):
        import asyncio
        from types import SimpleNamespace
        from unittest.mock import AsyncMock
        from worker.src.main import cloud
        response = SimpleNamespace(status=401, text=AsyncMock(return_value='{}'))
        js = SimpleNamespace(Object=SimpleNamespace(fromEntries=None),
                             fetch=AsyncMock(return_value=response))
        ffi = SimpleNamespace(to_js=lambda options, **kwargs: options)
        with patch.dict('sys.modules', {'js':js,'pyodide.ffi':ffi}):
            result = asyncio.run(cloud(SimpleNamespace(GROQ_API_KEY='dummy'), {}))
            self.assertEqual(result, (401, '{}'))
            self.assertEqual(js.fetch.await_args.args[1]['redirect'], 'manual')
            response.status = 307
            self.assertEqual(asyncio.run(cloud(SimpleNamespace(GROQ_API_KEY='dummy'), {})), (307, ''))
            response.text.assert_awaited_once()
