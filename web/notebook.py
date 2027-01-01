"""扩展与学习中心共用的本机笔记，独立于旧生词本，避免多进程改写同一份 JSON。"""
import json
import re
import sqlite3
from contextlib import contextmanager
from datetime import date, timedelta
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends
from web import runtime

router = APIRouter(prefix='/api/notebook', dependencies=[Depends(runtime.require_local)])
KINDS = ('单词', '短语', '表达', '句型', '语料', '片段')


@contextmanager
def database():
    db = sqlite3.connect(runtime.SAVE_DIR / 'reading.sqlite3', timeout=4)
    db.row_factory = sqlite3.Row
    try:
        db.executescript("""
        PRAGMA foreign_keys=ON;
        CREATE TABLE IF NOT EXISTS notes(id INTEGER PRIMARY KEY AUTOINCREMENT, term TEXT UNIQUE,
            title TEXT, kind TEXT, depth INTEGER, due TEXT, streak INTEGER DEFAULT 0,
            previous TEXT DEFAULT '[]', feedback TEXT DEFAULT '', revision INTEGER DEFAULT 0);
        CREATE TABLE IF NOT EXISTS contexts(id INTEGER PRIMARY KEY, note INTEGER REFERENCES notes ON DELETE CASCADE,
            sentence TEXT, meaning TEXT, page TEXT, site TEXT, day TEXT, UNIQUE(note,sentence,site));
        CREATE INDEX IF NOT EXISTS byday ON contexts(day);
        CREATE TABLE IF NOT EXISTS asked(note INTEGER REFERENCES notes ON DELETE CASCADE,
            question TEXT, PRIMARY KEY(note,question));
        """)
        with db:
            db.execute('BEGIN IMMEDIATE')
            yield db
    finally:
        db.close()


def clean(value, limit):
    if not isinstance(value, str) or len(value) > limit:
        raise ValueError
    return ' '.join(value.split())


def explanation(value):
    if not isinstance(value,str) or len(value)>6000:
        raise ValueError
    return '\n'.join(line.strip() for line in value.splitlines() if line.strip())


def enrich(data):
    """只补回相同原句的解释，不恢复已移除的笔记，也不改变练习状态。"""
    key = clean(data['text'],4500).casefold()
    sentence = clean(data['sentence'],12000)
    meaning = explanation(data['meaning'])
    if len(meaning.splitlines()) < 3:
        raise ValueError
    with database() as db:
        updated = db.execute("""UPDATE contexts SET meaning=?
            WHERE note=(SELECT id FROM notes WHERE term=?) AND sentence=?""",
            (meaning,key,sentence))
        return dict(ok=bool(updated.rowcount))


def status(data):
    key = clean(data['text'], 4500).casefold()
    sentence = clean(data['sentence'], 12000)
    with database() as db:
        row = db.execute("""SELECT id, due, streak, feedback, EXISTS(SELECT 1 FROM contexts WHERE note=notes.id AND sentence=?) known,
            (SELECT meaning FROM contexts WHERE note=notes.id AND sentence=? AND meaning!='' ORDER BY id DESC LIMIT 1) meaning
            FROM notes WHERE term=?""", (sentence,sentence,key)).fetchone()
        return dict(ok=True, saved=bool(row), known=bool(row and row['known']),
                    reviewDue=bool(row and row['feedback'] and row['streak']==0
                                   and row['due'] and row['due']<=date.today().isoformat()),
                    meaning=(row['meaning'] or '')[:6000] if row else '')


def recent(data):
    day = date.today().isoformat()
    url = clean(data['url'], 2048)
    where, args = {'page': ('WHERE site=?',(url,)), 'today': ('WHERE day=?',(day,)),
                   'recent': ('',())}[data['filter']]
    with database() as db:
        rows = db.execute("""SELECT title,meaning,kind,site,page,
            sentence,day FROM contexts JOIN notes ON notes.id=note
            """ + where + ' ORDER BY contexts.id DESC LIMIT 30', args)
        return dict(ok=True,items=[dict(r) for r in rows],
                    today=db.execute('SELECT count(*) FROM contexts WHERE day=?',(day,)).fetchone()[0],
                    total=db.execute('SELECT count(*) FROM notes').fetchone()[0])


def save(data):
    title = clean(data['text'],4500)
    key = title.casefold()
    sentence = clean(data['sentence'],12000)
    site = urlsplit(clean(data['url'],2048))
    if (not title or key not in sentence.casefold() or data['kind'] not in KINDS or
            site.scheme not in ('http','https') or not site.hostname or site.username):
        raise ValueError
    url = site._replace(query='',fragment='').geturl()
    day = date.today().isoformat()
    from web import store
    old = next((w for w in store.load_words() if str(w.get('word','')).casefold()==key),None)
    meaning = explanation(data.get('meaning',''))
    if not meaning and old:
        meaning = str(old.get('usage',''))[:400]
    with database() as db:
        existing = db.execute('SELECT id FROM notes WHERE term=?',(key,)).fetchone()
        if not existing and data.get('type') == 'append':
            return dict(ok=False)
        if existing:
            note = existing[0]
        else:
            note = db.execute('INSERT INTO notes(term,title,kind,depth,due) VALUES(?,?,?,?,?)',
                              (key,title,data['kind'],2 if old else 1,day)).lastrowid
        if db.execute('SELECT 1 FROM contexts WHERE note=? AND sentence=?',(note,sentence)).fetchone():
            return dict(ok=True,added=False)
        added = db.execute('INSERT OR IGNORE INTO contexts(note,sentence,meaning,page,site,day) VALUES(?,?,?,?,?,?)',
                           (note,sentence,meaning,clean(data['page'],300),url,day)).rowcount
        counts = db.execute('SELECT count(*),sum(site=?) FROM contexts WHERE day=?',(url,day)).fetchone()
        return dict(ok=True,added=bool(added),today=counts[0],pageCount=counts[1] or 0,
                    previous=bool(old or existing),usage=str((old or {}).get('usage',''))[:400])


@router.post('/list')
def listing():
    with database() as db:
        items = {row['id']:dict(row,examples=[]) for row in db.execute(
            'SELECT id,title,kind,depth,due,feedback FROM notes ORDER BY due,id DESC')}
        for row in db.execute('SELECT * FROM contexts ORDER BY id DESC'):
            items[row['note']]['examples'].append(dict(row))
    return dict(ok=True,items=list(items.values()),today=date.today().isoformat())


@router.post('/remove')
def remove(data: dict):
    with database() as db:
        db.execute('DELETE FROM notes WHERE id=?',(data['id'],))
    return dict(ok=True)


def generate(prompt, payload):
    from web import engine
    raw, source = engine.answer([{'role':'system','content':prompt},
                                 {'role':'user','content':json.dumps(payload,ensure_ascii=False)}],
                                module='archive',temperature=0.4)
    return json.loads(raw[raw.index('{'):raw.rindex('}')+1]),source


@router.post('/round')
def review(data: dict):
    from web import prompts
    with database() as db:
        row = db.execute('SELECT * FROM notes WHERE id=?',(data.get('id'),)).fetchone()
        if not row:
            return dict(ok=False,msg='笔记已移除。')
        context = db.execute('SELECT sentence FROM contexts WHERE note=? ORDER BY id DESC LIMIT 1',(row['id'],)).fetchone()[0]
    previous = json.loads(row['previous'])
    payload = dict(target=row['title'],kind=row['kind'],context=context,depth=row['depth'],last=previous,
                   weakness=row['feedback'][:400])
    grading = 'answers' in data
    try:
        if grading:
            answers = data['answers']
            if (not previous or data.get('revision')!=row['revision'] or not isinstance(answers,list)
                    or len(answers)!=len(previous) or not all(clean(a,3000) for a in answers)):
                return dict(ok=False,msg='请答完本轮题目。若笔记有变化，请重新开始。')
            result, source = generate(prompts.READING_GRADE_SYSTEM_PROMPT,dict(payload,answers=answers))
            passed = result['passed']
            feedback = result['feedback'].strip()
            if type(passed) is not bool or not feedback:
                raise ValueError
            streak = row['streak']+1 if passed else 0
            depth = min(3,row['depth']+int(not passed or streak%2==0))
            due = (date.today()+timedelta(days=(1,2,4,7,14)[min(streak,4)])).isoformat()
            sql = 'UPDATE notes SET depth=?,streak=?,feedback=?,due=?,revision=revision+1 WHERE id=? AND revision=?'
            args = (depth,streak,feedback,due)
            response = dict(passed=passed,feedback=feedback,due=due,depth=depth)
        else:
            result, source = generate(prompts.READING_QUIZ_SYSTEM_PROMPT,payload)
            questions = result['questions']
            if not isinstance(questions,list) or len(questions)!=row['depth']:
                raise ValueError
            questions = [clean(q,900) for q in questions]
            def normalize(q):
                return re.sub(r'[\W_]+','',q.casefold())
            keys = {normalize(q) for q in questions}
            if '' in keys or len(keys)!=len(questions) or keys.intersection(map(normalize,previous)):
                raise ValueError
            sql = 'UPDATE notes SET previous=?,revision=revision+1 WHERE id=? AND revision=?'
            args = (json.dumps(questions,ensure_ascii=False),)
            response = dict(questions=questions,revision=row['revision']+1)
    except (ValueError,AttributeError,KeyError,TypeError):
        return dict(ok=False,msg='题目重复或模型回复不完整，进度未改变，请重试。')
    with database() as db:
        if not grading and any(db.execute('SELECT 1 FROM asked WHERE note=? AND question=?',
                                         (row['id'],key)).fetchone() for key in keys):
            return dict(ok=False,msg='遇到以前练过的题目，请重新出题。')
        if not db.execute(sql,(*args,row['id'],row['revision'])).rowcount:
            return dict(ok=False,msg='笔记已更新，请重新开始。')
        if not grading:
            db.executemany('INSERT INTO asked VALUES(?,?)',[(row['id'],k) for k in keys])
    return dict(ok=True,source=source,**response)
