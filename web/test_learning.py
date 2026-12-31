"""仅使用临时目录和模拟模型。运行 venv/bin/python -m unittest web.test_learning。"""
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from web import dialogs, engine, runtime, store


class LearningTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        for module, attr in [(runtime, 'SAVE_DIR'), (store, 'RECORDS'), (store, 'WORDS_SUMMARY_LOG'),
                             (store, 'PARSE_SUMMARY_LOG'), (store, 'CHAT_SUMMARY_LOG'), (dialogs, 'DATABASE')]:
            change = patch.object(module, attr, root if attr == 'SAVE_DIR' else root / attr)
            change.start()
            self.addCleanup(change.stop)

    def test_source_limits(self):
        headers = {'x-ratelimit-remaining-requests': '0', 'x-ratelimit-remaining-tokens': '123'}
        self.assertEqual('groq / m · 余 0次/日 · 余 123T/分', engine.source_label('groq', 'm', headers))
        self.assertEqual('cloudflare / m', engine.source_label('cloudflare', 'm', headers))
        self.assertEqual('groq / m', engine.source_label('groq', 'm', {}))
        headers.update({'x-ratelimit-reset-requests': '2m59.56s', 'x-ratelimit-reset-tokens': '未知'})
        self.assertEqual('groq / m · 余 0次/日（重置需 2m59.56s） · 余 123T/分',
                         engine.source_label('groq', 'm', headers))

    def test_archive_preview(self):
        text = '## 原句\n' + 'a long sentence ' * 10 + 'ends here.'
        store.PARSE_SUMMARY_LOG.write_text('## 2026-01-01 09:00\n' + text, encoding='utf-8')
        self.assertEqual(text, store.archive_items('parse')[0]['full'])
        store.save_word('a', '释义')
        self.assertIsNone(store.archive_items('word')[0]['proficiency'])

    def test_note_identity(self):
        for key in ('1', '2'):
            store.append_record('a', 'b', record_id=key)
        store.add_note('b', '第二条', 'a', record_id='2')
        self.assertEqual([[], ['第二条']], [item['notes'] for item in store.load_records()])
        self.assertEqual(2, store.append_record('a', 'b', record_id='2'))
        self.assertTrue(Path(str(store.RECORDS) + '.bak').exists())

    def test_corrupt_json(self):
        for file, fn in [(store.RECORDS, store.append_record), (store.WORDS_SUMMARY_LOG, store.save_word)]:
            file.write_text('[{', encoding='utf-8')
            with self.assertRaises(store.ArchiveError):
                fn('a', 'b')
            self.assertEqual('[{', file.read_text(encoding='utf-8'))

    def test_old_record(self):
        store.RECORDS.write_text('[{"draft":"a","revised":"b"}]', encoding='utf-8')
        self.assertEqual('第 1 条', store.archive_items('draft')[0]['when'])

    def test_markdown_heading(self):
        store.CHAT_SUMMARY_LOG.write_text('## 2026-01-01 09:00\n问题\n## 原因\n正文', encoding='utf-8')
        self.assertEqual(['问题\n## 原因\n正文'], store.recent_md('chat'))

    def test_history_conflict(self):
        data = {'id':'a', 'version':0, 'messages':[{'role':'user','content':'问题'}]}
        self.assertTrue(dialogs.save_dialog(data)['ok'])
        self.assertFalse(dialogs.save_dialog(data)['ok'])
        self.assertEqual(data['messages'], dialogs.dialogs()[0]['messages'])

    def test_incomplete_reply(self):
        self.assertIsNone(engine.collect([{'delta':'部分内容'}, {'warn':'中断'}]))
        self.assertFalse(dialogs.messages({'messages':[{'role':'assistant','content':'部分','partial':True}]}))

    def test_printer_repair_only_missing_field(self):
        original = ('So I just fixed my 3D printer and it seems works fine. '
                    'There was something wrong with my 3D printer earlier.')
        minimal = original.replace('seems works', 'seems to work')
        natural = 'I just fixed my 3D printer, and it seems to be working fine now. It was acting up earlier.'
        with patch.object(engine, '_combos', return_value=[]), \
                patch('web.models.discover', return_value={'test': ('completion',)}), \
                patch('web.models.preferences', return_value={}), patch.object(engine.local, 'chat') as chat:
            chat.side_effect = [[{'message': {'content': json.dumps(obj)}}]
                                for obj in ({'minimal': minimal}, {'natural': natural})]
            result, = engine.stream_correction(original)
            self.assertEqual((result['minimal'], result['delta']), (minimal, natural))
            self.assertEqual([c.kwargs['format']['required'] for c in chat.call_args_list],
                             [['minimal', 'natural'], ['natural']])
            self.assertEqual(chat.call_args.kwargs['messages'][-1]['content'], original)

    def test_partial_does_not_mix_providers(self):
        with patch.object(engine, 'stream_cloud', return_value=[{'delta': '{"minimal":"A"}'}]), \
                patch.object(engine, 'stream_local', return_value=[{'delta': '{"natural":"B"}'}]):
            result, = engine.stream_correction('Original')
            self.assertIn('error', result)
            self.assertNotIn('delta', result)
            self.assertEqual(result['partial'], {'minimal': 'A'})

    def test_bad_json_and_interrupted_retries(self):
        for bad in ([{'delta': 'not json'}], [{'delta': '{"natural":"Bad","minimal":"Bad"}'}, {'warn':'断流'}]):
            with patch.object(engine, 'stream_cloud', return_value=[]), \
                    patch.object(engine, 'stream_local', side_effect=[bad, [{'delta':'{"minimal":"ok","natural":"ok"}'}]]):
                result, = engine.stream_correction('ok')
                self.assertEqual(result['minimal'], 'ok')
                self.assertEqual(result['delta'], 'ok')

    def test_incompatible_schema_only_falls_back_before_stream(self):
        with patch.object(engine, '_combos', return_value=[]), \
                patch('web.models.discover', return_value={'test': ('completion',)}), \
                patch('web.models.preferences', return_value={}), patch.object(engine.local, 'chat') as chat:
            chat.side_effect = [engine.ollama.ResponseError('不支持', 400),
                                [{'message': {'content': '{"最小修改":"a","地道版":"b"}'}}]]
            result, = engine.stream_correction('a')
            self.assertEqual(result['delta'], 'b')
            self.assertEqual(chat.call_args.kwargs['format'], 'json')

    def test_cloud_schema_rejection_does_not_drop_validation(self):
        from types import SimpleNamespace
        from unittest.mock import Mock
        client = Mock()
        create = client.chat.completions.with_raw_response.create
        rejected = RuntimeError()
        rejected.status_code = 400
        raw = Mock(headers={})
        delta = SimpleNamespace(content='{"minimal":"We agree.","natural":"We agree."}')
        raw.parse.return_value = [SimpleNamespace(choices=[SimpleNamespace(delta=delta)])]
        create.side_effect = [rejected, raw]
        with patch.object(engine, '_combos', return_value=[('groq', client, 'test')]), \
                patch.object(engine, 'stream_local') as local:
            result, = engine.stream_correction('We agree.')
            self.assertEqual(result['minimal'], 'We agree.')
            self.assertEqual(create.call_args_list[0].kwargs['response_format']['type'], 'json_schema')
            self.assertNotIn('response_format', create.call_args.kwargs)
            local.assert_not_called()

    def test_quiz_validation(self):
        from web.structured import quiz_data
        for bad in (-1, 5.1, True, None, 'nan', float('inf'), float('nan')):
            self.assertIsNone(quiz_data('score', {'proficiency': bad, 'issue': '描述'}))
        self.assertEqual(quiz_data('score', {'proficiency':'3.5','issue':'反馈'})['proficiency'], 3.5)
        self.assertIsNone(quiz_data('grade', {'result':'unknown', 'feedback':'反馈'}))
        self.assertIsNone(quiz_data('questions', {'questions': [None, {}]}))
        self.assertIsNone(quiz_data('questions', {'questions': 'bad'}))

    def test_quiz_retries_before_local_fallback(self):
        with patch.object(engine, 'stream_cloud', return_value=[{'delta': '{"result":"unknown"}'}]) as cloud, \
                patch.object(engine, 'stream_local', return_value=[{'delta':'{"result":"wrong","feedback":"时态"}'}]):
            grade, _ = engine.answer([{'role':'system','content':'判题'}], structured='grade', module='word')
            self.assertEqual(cloud.call_count, 2)
            self.assertEqual(grade['result'], 'wrong')

    def test_correction_fallback(self):
        with patch.object(engine, 'stream_cloud', return_value=[{'delta':'{}'}]), \
             patch.object(engine, 'stream_local', return_value=[{'delta':'{"minimal":"a","natural":"b"}'}]):
            result = list(engine.stream_correction('a', '正式写作'))
        self.assertEqual({'source':'', 'minimal':'a', 'delta':'b'}, result[0])


if __name__ == '__main__':
    unittest.main()
