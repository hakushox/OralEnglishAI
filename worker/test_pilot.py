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
        self.assertEqual(self.client.post('/translate').status_code,401)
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
