"""仅使用临时目录和模拟模型。运行 venv/bin/python -m unittest web.test_learning。"""
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from web import dialogs, engine, store


class LearningTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        for module, attr in [(store, 'RECORDS'), (store, 'WORDS_SUMMARY_LOG'),
                             (store, 'PARSE_SUMMARY_LOG'), (store, 'CHAT_SUMMARY_LOG'), (dialogs, 'DATABASE')]:
            change = patch.object(module, attr, root / attr)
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

    def test_correction_fallback(self):
        with patch.object(engine, 'stream_cloud', return_value=[{'delta':'{}'}]), \
             patch.object(engine, 'stream_local', return_value=[{'delta':'{"minimal":"a","natural":"b"}'}]):
            result = list(engine.stream_correction('a', '正式写作'))
        self.assertEqual({'source':'', 'minimal':'a', 'delta':'b'}, result[0])


if __name__ == '__main__':
    unittest.main()
