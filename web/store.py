"""
浏览器版的档案读写层。

路径常量全部复用 save_path.py（那是所有落盘的唯一真相），
但写入函数自己实现 —— save_path.py:save_word_summary() 里有 prompt_toolkit 的
交互式 prompt()，在服务进程里会把请求永久挂住。

数据跟终端版**共用同一份文件**，两边看到的记录是同一批。
"""

import json
import os
import re
import tempfile
from datetime import datetime
from functools import wraps
from threading import RLock
from uuid import uuid4

from save_path import (
    RECORDS,
    CHAT_SUMMARY_LOG,
    PARSE_SUMMARY_LOG,
    WORDS_SUMMARY_LOG,
)


# ---------- 造句记录 ----------

class ArchiveError(Exception):
    """保留无法解析的学习资料，避免下一次写入将其清空。"""


_lock = RLock()


def _locked(fn):
    @wraps(fn)
    def call(*args, **kwargs):
        with _lock:
            return fn(*args, **kwargs)
    return call


def _load_list(path):
    if not path.exists():
        return []
    try:
        items = json.loads(path.read_text(encoding='utf-8'))
    except (ValueError, OSError) as exc:
        raise ArchiveError from exc
    if not isinstance(items, list) or not all(isinstance(item, dict) for item in items):
        raise ArchiveError
    return items


def _replace(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        try:
            tmp.write(data)
            tmp.flush()
            os.fsync(tmp.fileno())
            tmp.close()
            os.replace(tmp.name, path)
        finally:
            tmp.close()
            if os.path.exists(tmp.name):
                os.unlink(tmp.name)


def _write(path, text):
    if path.exists():
        _replace(path.with_name(path.name + '.bak'), path.read_bytes())
    _replace(path, text.encode('utf-8'))


def load_records():
    return _load_list(RECORDS)


def _write_records(records):
    _write(RECORDS, json.dumps(records, ensure_ascii=False, indent=4))


@_locked
def append_record(draft, revised, notes=None, *, record_id='', minimal='', scene=''):
    records = load_records()
    if record_id and any(r.get('record_id') == record_id for r in records):
        return len(records)
    records.append({'draft': draft, 'revised': revised, 'notes': notes or [],
                    'record_id': record_id or uuid4().hex, 'minimal': minimal,
                    'scene': scene, 'time': datetime.now().strftime('%Y-%m-%d %H:%M')})
    _write_records(records)
    return len(records)


@_locked
def add_note(revised, note, draft='', *, record_id='', minimal='', scene=''):
    records = load_records()
    for item in reversed(records):
        if record_id and item.get('record_id') != record_id:
            continue
        if item.get('revised') == revised and item.get('draft') == draft:
            item.setdefault('notes', []).append(note)
            _write_records(records)
            return True
    append_record(draft, revised, [note], record_id=record_id, minimal=minimal, scene=scene)
    return False


def load_words():
    return _load_list(WORDS_SUMMARY_LOG)


def extract_stars(text):
    """从解析正文里抽出星级（WORD_PARSE_SYSTEM_PROMPT 要求用 ★ 标"高级程度/地道程度"）。

    必须单独存成字段：追问后存档会先走 REVIEW_WORDS_SYSTEM_PROMPT 总结，
    而那个 prompt 不要求保留星级，一总结就丢了。
    """
    m = re.search(r'★+☆*', text or '')
    return m.group(0) if m else ''


@_locked
def save_word(word, usage, stars=''):
    """存/覆盖一个词的笔记。

    不能用 save_path.save_word_summary() —— 它发现重名时会弹交互式 prompt()
    问要不要覆盖，在服务进程里会把请求永久挂住。这里直接覆盖，
    界面上会显示存了什么，用户能自己判断。
    """
    words = load_words()
    stamp = datetime.now().strftime('%Y-%m-%d %H:%M')
    stars = stars or extract_stars(usage)
    for item in words:
        if item.get('word', '').lower() == word.lower():
            item['usage'] = usage
            item['time'] = stamp
            if stars:
                item['stars'] = stars
            _write_words(words)
            return 'updated'
    entry = {'word': word, 'usage': usage, 'time': stamp}
    if stars:
        entry['stars'] = stars
    words.append(entry)
    _write_words(words)
    return 'created'


@_locked
def set_proficiency(word, proficiency, issue):
    """测验结束后把熟练度和问题点写回生词本。

    不直接用 save_path.update_word_proficiency —— 它按 `item['word'] == word`
    精确匹配（大小写敏感），而这里别处都是不分大小写匹配的，
    大小写不一致时会静默写不进去。
    """
    words = load_words()
    for item in words:
        if item.get('word', '').lower() == (word or '').lower():
            item['proficiency'] = proficiency
            item['issue'] = issue
            _write_words(words)
            return True
    return False


# ---------- markdown 日志 ----------

def _load_md_entries(path):
    """两个 summary 日志的格式都是反复追加的 '\n## 时间戳\n正文'，按这个切开"""
    if not path.exists():
        return []
    raw = path.read_text(encoding='utf-8')
    entries = []
    for block in re.split(r'\n## (?=\d{4}-\d\d-\d\d )', raw):
        block = block.strip()
        if not block:
            continue
        block = block.lstrip('# ').strip()
        head, _, body = block.partition('\n')
        entries.append({'when': head.strip(), 'body': body.strip()})
    return entries


def _write_md_entries(path, entries):
    """按 save_chat_summary() 的格式重建整个文件。

    格式很简单（反复追加 '\n## 时间戳\n正文\n'），所以解析-重建是无损的，
    但这是终端版也在追加的文件，改之前跑过往返一致性检查。
    """
    _write(path, ''.join(f'\n## {e["when"]}\n{e["body"]}\n' for e in entries))


def _write_words(words):
    _write(WORDS_SUMMARY_LOG, json.dumps(words, ensure_ascii=False, indent=4))


# ---------- 追加两个 md 笔记 ----------
#
# save_path 里这两个函数是纯追加、没有交互式 prompt()，可以安全复用
# （不像 save_word_summary 会弹确认把请求挂死）。

@_locked
def save_parse_note(text):
    from save_path import save_parse_summary
    save_parse_summary(text)


@_locked
def save_chat_note(text):
    from save_path import save_chat_summary
    save_chat_summary(text)


def recent_md(kind, n=10):
    """取最近 n 条 md 笔记的正文，供"复习过往笔记"用"""
    path = PARSE_SUMMARY_LOG if kind == 'parse' else CHAT_SUMMARY_LOG
    return [e['body'] for e in _load_md_entries(path)][-n:]


# ---------- 删除 / 撤销 ----------

# 只留最近一次删除，供撤销用。本地单用户程序，放内存够了；
# 进程重启后撤销不了，但那时用户早就离开这个界面了。
_last_deleted = None


def _source(kind):
    """返回 (读函数, 写函数)，把四类记录各自的存储差异收在这里"""
    if kind == 'draft':
        return load_records, _write_records
    if kind == 'word':
        return load_words, _write_words
    if kind in ('parse', 'chat'):
        path = PARSE_SUMMARY_LOG if kind == 'parse' else CHAT_SUMMARY_LOG
        return (lambda: _load_md_entries(path),
                lambda items: _write_md_entries(path, items))
    return None, None


@_locked
def delete_item(kind, index):
    read, write = _source(kind)
    if read is None:
        return False
    items = read()
    if not 0 <= index < len(items):
        return False
    global _last_deleted
    _last_deleted = (kind, index, items.pop(index))
    write(items)
    return True


@_locked
def restore_last():
    global _last_deleted
    if _last_deleted is None:
        return False
    kind, index, payload = _last_deleted
    read, write = _source(kind)
    items = read()
    items.insert(min(index, len(items)), payload)      # 插回原位，不是追加到末尾
    write(items)
    _last_deleted = None
    return True


# ---------- 档案页 ----------

def _first_line(text, limit=60):
    line = (text or '').strip().split('\n')[0].lstrip('# ').strip()
    return line[:limit]


# 正文一律发全文，截断交给前端（CSS 收起 + 点击展开）。
# 之前在这里截成 90/120 字，前端连全文都拿不到，用户点开也只有节选。
# 数据量很小（几 KB），没有分页的必要。


def archive_items(kind='all'):
    """把四类记录合成前端要的卡片列表。

    新练习显示时间，老记录保留序号。无须改写已有文件。
    """
    items = []

    records = load_records()
    total = len(records)
    for pos, r in enumerate(reversed(records)):
        real = total - 1 - pos                  # 在 RECORDS 里的真实下标，删除时要用
        note = (r.get('notes') or [None])[-1]
        items.append({
            'kind': 'draft', 'kindLabel': '造句', 'id': real,
            'when': r.get('time') or f'第 {real + 1} 条',
            'minimal': r.get('minimal', ''), 'scene': r.get('scene', ''),
            'old': r.get('draft') or '',
            'title': r.get('revised') or '',
            'note': note or '',
        })

    timed = []
    for wi, w in enumerate(load_words()):
        detail = w.get('usage') or ''
        if w.get('proficiency') is not None:
            detail = f"熟练度 {w['proficiency']}/5 · " + detail
        timed.append({
            'kind': 'word', 'kindLabel': '单词', 'id': wi,
            'when': w.get('time', ''),
            'title': w.get('word', ''),
            'body': detail,
            'proficiency': w.get('proficiency'),
        })

    for ei, e in enumerate(_load_md_entries(PARSE_SUMMARY_LOG)):
        head = _first_line(e['body'])
        timed.append({
            'kind': 'parse', 'kindLabel': '句型', 'id': ei,
            'when': e['when'],
            'title': head,
            'full': e['body'],
            'body': e['body'][len(head):].lstrip(),
        })

    for ei, e in enumerate(_load_md_entries(CHAT_SUMMARY_LOG)):
        timed.append({
            'kind': 'chat', 'kindLabel': '对话', 'id': ei,
            'when': e['when'],
            'body': e['body'],
        })

    timed.sort(key=lambda x: x['when'], reverse=True)   # 时间戳是 'YYYY-MM-DD HH:MM'，字典序即时间序
    items.extend(timed)

    if kind != 'all':
        items = [i for i in items if i['kind'] == kind]
    return items
