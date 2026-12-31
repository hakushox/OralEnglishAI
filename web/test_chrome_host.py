"""只用模拟模型检查扩展通信、段落对应和本地限制。"""
import io
import json
import struct
import unittest
from unittest.mock import patch

from web import chrome_host, engine, routing


class ReaderTests(unittest.TestCase):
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
