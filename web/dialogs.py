"""本地完整问答，与手动存档的精炼笔记分开。版本号避免两个标签页互相覆盖。"""
import json
import sqlite3
from contextlib import closing
from time import time_ns

from fastapi import APIRouter, Body
from save_path import SAVE_DIR

router = APIRouter()
DATABASE = SAVE_DIR / 'dialogs.sqlite3'


def connect():
    db = sqlite3.connect(DATABASE)
    db.execute('''CREATE TABLE IF NOT EXISTS dialogs (
        id TEXT PRIMARY KEY, version INTEGER, updated INTEGER, content TEXT)''')
    return db


def messages(payload):
    history = payload.get('messages', [])
    return [{'role': m['role'], 'content': m['content']} for m in history
            if isinstance(m, dict) and m.get('role') in ('user', 'assistant')
            and isinstance(m.get('content'), str) and m['content'].strip() and not m.get('partial')]


@router.get('/api/dialogs')
def dialogs():
    with closing(connect()) as db:
        rows = db.execute('SELECT id, version, content FROM dialogs ORDER BY updated DESC')
        return [dict(id=i, version=v, messages=json.loads(c)) for i, v, c in rows]


@router.post('/api/dialogs')
def save_dialog(payload: dict = Body(...)):
    key = payload.get('id')
    version = payload.get('version')
    if not isinstance(key, str) or not isinstance(version, int) or not messages(payload):
        return {'ok': False, 'msg': '对话内容不完整'}
    content = json.dumps(payload['messages'], ensure_ascii=False)
    with closing(connect()) as db, db:
        if version == 0:
            result = db.execute('INSERT OR IGNORE INTO dialogs VALUES (?, 1, ?, ?)',
                                (key, time_ns(), content))
        else:
            result = db.execute('UPDATE dialogs SET version=version+1, updated=?, content=? WHERE id=? AND version=?',
                                (time_ns(), content, key, version))
        if not result.rowcount:
            return {'ok': False, 'msg': '这段对话在别处更新过，请刷新后查看'}
    return {'ok': True, 'version': version + 1}
