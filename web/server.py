"""
SpeakNatural 浏览器版后端。

已接真实逻辑：练习主流程、语音合成、档案页（含分析语法习惯 / 删除）、
单词模块、长难句、英语答疑。


流式接口统一按行返回 JSON（NDJSON），事件类型见 web/engine.py 的说明。
"""

from functools import lru_cache
import base64
import json
import os
import tempfile
from pathlib import Path

from fastapi import Request, Body, FastAPI, File, Form, UploadFile
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles

import review

from web import notebook, dialogs, bundle, engine, prompts, routing, stt, store, tts, setup, updates

# 不能写 Path(__file__).parent —— 打包后 __file__ 在 archive 里，目录并不存在
STATIC_DIR = bundle.resource('web', 'static')

app = FastAPI(title='SpeakNatural')
app.include_router(dialogs.router)
app.include_router(notebook.router)
app.include_router(setup.router)
app.include_router(updates.router)


@app.exception_handler(engine.ModelUnavailable)
async def unavailable(request, exc):
    return JSONResponse({'ok': False, 'msg': str(exc)})


@app.exception_handler(store.ArchiveError)
async def archive_error(request, exc):
    return JSONResponse({'ok': False, 'msg': '学习文件无法读取，已停止写入。请检查原文件和备份。'},
                        status_code=409)


class NoCacheStatic(StaticFiles):
    """前端文件一律不许浏览器缓存。

    本地程序，文件就在硬盘上，重读的代价是零；而缓存的代价很大 ——
    改完前端后页面还在跑旧 JS，表现成"功能没生效"，极难和"后端没重启"区分开。
    """
    async def get_response(self, path, scope):
        response = await super().get_response(path, scope)
        response.headers['Cache-Control'] = 'no-store, must-revalidate'
        return response


app.mount('/static', NoCacheStatic(directory=STATIC_DIR), name='static')



@app.get('/')
async def index():
    return FileResponse(STATIC_DIR / 'index.html')


# ==================== 流式辅助 ====================

def ndjson(events, remember=None):
    """把 engine 的事件流转成 NDJSON 响应。

    remember 是可选的回调，流结束后把完整正文交给它 —— 用于多轮对话把
    assistant 的回复追加回 thread。
    """
    def gen():
        full = []
        complete = True
        for ev in events:
            if ev.get('error') or ev.get('warn'):
                complete = False
            if ev.get('delta'):
                full.append(ev['delta'])
            yield json.dumps(ev, ensure_ascii=False) + '\n'
        if complete and remember is not None:
            remember(''.join(full))

    return StreamingResponse(gen(), media_type='application/x-ndjson')


# ==================== 练习 ====================

@app.post('/api/practice/correct')
def correct(payload: dict = Body(...)):
    text = (payload.get('text') or '').strip()
    if not text:
        return ndjson(iter([{'error': '（没有收到内容）'}]))
    scene = payload.get('scene', '日常口语')
    if scene not in ('日常口语', '日常写作', '正式写作'):
        scene = '日常口语'
    return ndjson(engine.stream_correction(text, scene, local_first=payload.get('order') == 'local'))


# 用页面随机标识隔离追问，防止不同窗口互相串题。只在完整回答后追加。
@lru_cache(maxsize=64)
def _page(key):
    return {}


def _threads(payload):
    return _page(str(payload.get('page', 'default'))[:64])


def _start(payload, topic, messages):
    _threads(payload)[topic] = messages

    def remember(full):
        if full.strip():
            messages.append({'role': 'assistant', 'content': full})

    return ndjson(engine.stream_answer(messages.copy(), module=topic, temperature=0.3), remember)


@app.post('/api/word/followup')
@app.post('/api/parse/followup')
@app.post('/api/practice/why/followup')
def followup(request: Request, payload: dict = Body(...)):
    topic = request.url.path.split('/')[2]
    thread = _threads(payload).get(topic)
    question = (payload.get('question') or '').strip()
    if not question or not thread or thread[-1]['role'] != 'assistant':
        return ndjson(iter([{'error': '缺少问题或上下文，请重新开始本轮分析'}]))
    messages = thread + [{'role': 'user', 'content': question + prompts.FOLLOWUP_GUARD}]

    def remember(full):
        if full.strip():
            thread.extend([{'role': 'user', 'content': question},
                           {'role': 'assistant', 'content': full}])

    return ndjson(engine.stream_answer(messages, module=topic, temperature=0.3), remember)


@app.post('/api/practice/why')
def why(payload: dict = Body(...)):
    return _start(payload, 'practice', engine.build_why_messages(
        payload.get('draft', ''), payload.get('revised', ''), payload.get('minimal', ''), payload.get('scene', '日常口语')))


def _practice_info(payload):
    return {k: str(payload.get(k) or '') for k in ('record_id', 'minimal', 'scene')}


@app.post('/api/practice/save')
async def save(payload: dict = Body(...)):
    draft = (payload.get('draft') or '').strip()
    revised = (payload.get('revised') or '').strip()
    if not revised:
        return {'ok': False, 'msg': '没有可保存的内容'}
    total = store.append_record(draft, revised, **_practice_info(payload))
    return {'ok': True, 'total': total}


@app.post('/api/practice/save-note')
def save_note(payload: dict = Body(...)):
    """把「为什么这么改」的讨论挂到对应记录上。

    只要追问过就先总结再存。

    终端版 edgetts.py:944 的阈值是"追问超过 3 次"，太高了：
    只追问一轮时它存最后一条回复，而第一轮的语法分析（真正的重点）就丢了。
    这里改成只有"从没追问过"才直接存那一条，否则一律总结。
    """
    revised = (payload.get('revised') or '').strip()
    draft = (payload.get('draft') or '').strip()
    _why_thread = _threads(payload).get('practice', [])
    answers = [m['content'] for m in _why_thread if m['role'] == 'assistant']
    if not revised or not answers:
        return {'ok': False, 'msg': '没有可保存的分析'}

    source = ''
    if len(answers) > 1:
        note, source = engine.answer(
            _why_thread + [{'role': 'user', 'content': prompts.practice_note_prompt(len(answers))}],
            module='practice', temperature=0.2)
        if not note:
            return {'ok': False, 'msg': '总结失败，原笔记未更改，请重试'}
    else:
        note = answers[-1]

    matched = store.add_note(revised, note, draft, **_practice_info(payload))
    return {'ok': True, 'matched': matched, 'summarized': len(answers) > 1, 'note': note, 'source': source}


@app.get('/api/env')
def env():
    return setup.environment()


@app.post('/api/transcribe')
def transcribe(audio: UploadFile = File(...), lang: str = Form('en')):
    """接收浏览器录的音频，转成文字。

    lang 由前端按输入框传：造句/句子/查词框传 en，追问框和随便问传 zh，
    传 auto 则让模型自己判断。写成 def（非 async）是有意的 ——
    转写是 CPU 密集且阻塞的，FastAPI 会把同步端点放进线程池，不会卡住事件循环。
    """
    if not stt.ready():
        return {'ok': False, 'msg': '请先启用语音输入并等待模型就绪。'}
    suffix = Path(audio.filename or 'rec.webm').suffix or '.webm'
    with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as f:
        f.write(audio.file.read())
        tmp = f.name
    try:
        text, err = stt.transcribe(tmp, None if lang == 'auto' else lang)
    finally:
        os.unlink(tmp)
    if err:
        return {'ok': False, 'msg': err}
    if not text:
        return {'ok': False, 'msg': '没听清，再说一次？'}
    return {'ok': True, 'text': text}


# ==================== 语音合成 ====================

def active_module(payload):
    module = payload.get('module')
    return module if module in routing.MODULES else 'word'


@app.post('/api/tts')
async def speak(payload: dict = Body(...)):
    """返回 base64 的 mp3 + 词级时间戳。

    音频和时间戳要一起给前端（跟读高亮需要对齐），所以走 JSON 而不是裸 bytes。
    句子都很短，base64 撑大 1/3 可以接受。
    """
    text = (payload.get('text') or '').strip()
    if routing.resolve(active_module(payload))[0] == 'local':
        return {'ok': False, 'device_only': True}
    rate = payload.get('rate') or tts.DEFAULT_RATE
    data, marks = await tts.synthesize(text, rate=rate)
    if data is None:
        return {'ok': False, 'msg': '语音合成失败（通常是网络问题）'}
    return {
        'ok': True,
        'audio': base64.b64encode(data).decode('ascii'),
        'marks': marks,
    }


# ==================== 档案 ====================

@app.get('/api/archive')
async def archive(filter: str = 'all'):
    return store.archive_items(filter)


@app.post('/api/archive/delete')
async def delete_record(payload: dict = Body(...)):
    """删一条记录。删掉的内容在内存里留一份，可以撤销 ——
    这是用户攒了很久的学习档案，误删不该没救。"""
    kind = payload.get('kind') or ''
    index = payload.get('id')
    if not isinstance(index, int):
        return {'ok': False, 'msg': '缺少记录编号'}
    ok = store.delete_item(kind, index)
    return {'ok': ok, 'msg': '' if ok else '这条记录已经不在了，刷新一下看看'}


@app.post('/api/archive/undo')
async def undo_delete():
    ok = store.restore_last()
    return {'ok': ok, 'msg': '' if ok else '没有可撤销的删除'}


@app.post('/api/archive/analyze')
def analyze_patterns():
    """分析语法习惯。复用 review.py:REVIEW_SYSTEM_PROMPT，
    取法跟终端版 review_patterns() 一致：最近 30 条 draft。"""
    drafts = [r['draft'] for r in store.load_records()[-30:] if r.get('draft')]
    if len(drafts) < 3:
        return ndjson(iter([{'error': f'记录太少（{len(drafts)} 条），攒到 3 条以上再分析'}]))
    numbered = '\n'.join(f'{i + 1}. {d}' for i, d in enumerate(drafts))
    messages = [
        {'role': 'system', 'content': review.REVIEW_SYSTEM_PROMPT},
        {'role': 'user', 'content': f'以下是用户最近{len(drafts)}句英语练习原句，请按要求分析:\n\n{numbered}'},
    ]
    return ndjson(engine.stream_answer(messages, module='archive', temperature=0.3))


# ==================== 单词 ====================

@app.get('/api/words')
async def words():
    """生词本列表。已经是真实数据（store.load_words 读 WORDS_SUMMARY_LOG）。

    proficiency 可能不存在 —— 只有做过「出题练一练」的词才有，前端要有"未测过"态。
    """
    # 带上 usage，生词本抽屉里点开就能就地看笔记，不用再发一次请求。
    # 数据量小（几十条 × 几百字），一次给完最省事。
    raw = store.load_words()
    total = len(raw)
    return [
        {
            # id 是在 WORDS_SUMMARY_LOG 里的真实下标 —— 下面 reversed 过，
            # 显示顺序跟存储顺序相反，删除必须按真实下标走
            'id': total - 1 - i,
            'word': w.get('word', ''),
            'time': w.get('time', ''),
            'proficiency': w.get('proficiency'),
            'issue': w.get('issue', ''),
            'usage': w.get('usage', ''),
            # 老记录没有 stars 字段，退回从正文里现抽，免得需要数据迁移
            'stars': w.get('stars') or store.extract_stars(w.get('usage', '')),
        }
        for i, w in enumerate(reversed(raw))       # 最近存的排前面
    ]


@app.get('/api/words/{word}')
async def word_note(word: str):
    """读某个词**已经存下来的笔记**（不是重新解析）。真实数据。"""
    for w in store.load_words():
        if w.get('word', '').lower() == word.lower():
            return {'ok': True, **w}
    return {'ok': False, 'msg': '生词本里没有这个词'}


@app.post('/api/word/analyze')
def word_analyze(payload: dict = Body(...)):
    word = (payload.get('word') or '').strip()
    if not word:
        return ndjson(iter([{'error': '请先输入单词或短语'}]))
    if len(word) <= 150:
        notebook.record_lookup(word)
    return _start(payload, 'word', [
        {'role': 'system', 'content': prompts.WORD_SYSTEM_PROMPT},
        {'role': 'user', 'content': word},
    ])


@app.post('/api/word/open')
async def word_open(payload: dict = Body(...)):
    word = (payload.get('word') or '').strip()
    entry = await word_note(word)
    if entry.get('ok'):
        _threads(payload)['word'] = [
            {'role': 'system', 'content': prompts.WORD_SYSTEM_PROMPT},
            {'role': 'user', 'content': entry['word']},
            {'role': 'assistant', 'content': entry.get('usage', '')},
        ]
    return entry


# ==================== 单词：出题练一练 ====================
#
# 状态全部由**代码**维护（第几题、错了几次、完整记录），不依赖模型记住上下文 ——
# 终端版 run_practice_session() 就是这个思路，模型只负责出题和判单题。
#
# 关键的安全点：answer_hint（答案要点）**绝不发给前端**。
# 终端版不存在这问题（答案在同一个进程里），浏览器版如果发过去，
# 用户在开发者工具里就能直接看到答案，测验就没意义了。判题必须留在后端。
_quiz = {'word': '', 'usage': '', 'questions': [], 'i': 0, 'wrong': 0, 'transcript': []}

MAX_WRONG = 3        # 同一题错满 3 次就给答案要点、进下一题（跟终端版一致）


def _quiz_active():
    """这轮还有没有在等作答的题。

    不能只判断 questions 非空 —— 答完最后一题后 i 已越界而 questions 还在，
    直接取 questions[i] 会 IndexError，接口返回空响应。
    """
    return bool(_quiz['questions']) and _quiz['i'] < len(_quiz['questions'])


def _quiz_view():
    """当前题目对外的样子 —— 只给题面，不给答案"""
    q = _quiz['questions'][_quiz['i']]
    return {
        'index': _quiz['i'] + 1,
        'total': len(_quiz['questions']),
        'type': q.get('type', ''),
        'explanation': q.get('explanation', ''),
        'question': q.get('question', ''),
        'source': _quiz.get('source', ''),
        'tries': _quiz['wrong'],
        'max_tries': MAX_WRONG,
    }


@app.post('/api/word/quiz/start')
def quiz_start(payload: dict = Body(...)):
    word = (payload.get('word') or '').strip()
    entry = next((w for w in store.load_words()
                  if w.get('word', '').lower() == word.lower()), None)
    if entry is None:
        return {'ok': False, 'msg': '生词本里没有这个词，先存进来再测'}

    data, source = engine.answer([
        {'role': 'system', 'content': review.QUESTION_GEN_SYSTEM_PROMPT},
        {'role': 'user', 'content': f"单词：{entry['word']}\n用法：{entry.get('usage', '')}"},
    ], module='word', temperature=0.6, structured='questions')
    questions = (data or {}).get('questions') or []
    if not questions:
        return {'ok': False, 'msg': '出题失败了，再试一次'}

    _quiz.update(source=source, word=entry['word'], usage=entry.get('usage', ''),
                 questions=questions, i=0, wrong=0, transcript=[])
    return {'ok': True, 'q': _quiz_view()}


@app.post('/api/word/quiz/answer')
def quiz_answer(payload: dict = Body(...)):
    if not _quiz_active():
        return {'ok': False, 'msg': '这轮测验已经答完了，点「完成」看评估'}
    answer = (payload.get('answer') or '').strip()
    if not answer:
        return {'ok': False, 'msg': '先写点什么再提交'}

    q = _quiz['questions'][_quiz['i']]
    data, source = engine.answer([
        {'role': 'system', 'content': review.GRADE_ANSWER_SYSTEM_PROMPT},
        {'role': 'user', 'content': f"题目：{q.get('question')}\n"
                                    f"参考答案要点：{q.get('answer_hint')}\n"
                                    f"用户回答：{answer}"},
    ], module='word', temperature=0.1, structured='grade')
    # 批改抽风时不判死 —— 让用户重答，而不是卡住整个流程（跟终端版一致）
    grade = data if data and data.get('result') in ('correct', 'close', 'wrong') else {
        'result': 'retry', 'feedback': '批改暂时失败，再提交一次'}

    result = grade.get('result')
    if result == 'retry':
        return {'ok': True, 'result': 'retry', 'source': source, 'feedback': grade.get('feedback', '')}

    _quiz['transcript'].append({
        'question': q.get('question'), 'user_answer': answer,
        'result': result, 'feedback': grade.get('feedback'),
    })

    # correct / close 都算过；wrong 允许重试，错满 MAX_WRONG 次才放行
    if result == 'wrong':
        _quiz['wrong'] += 1
        if _quiz['wrong'] < MAX_WRONG:
            return {'ok': True, 'result': 'wrong', 'source': source, 'feedback': grade.get('feedback', ''),
                    'retry': True, 'tries': _quiz['wrong'], 'max_tries': MAX_WRONG}
        # 错满了，把答案要点给出来（这时候才给，不提前泄露）
        return _quiz_advance({'result': 'wrong', 'source': source, 'feedback': grade.get('feedback', ''),
                              'answer': q.get('answer_hint', '')})

    return _quiz_advance({'result': result, 'source': source, 'feedback': grade.get('feedback', ''),
                          'answer': grade.get('correct_answer', '')})


def _quiz_advance(extra):
    _quiz['wrong'] = 0
    _quiz['i'] += 1
    out = {'ok': True, **extra}
    if _quiz['i'] >= len(_quiz['questions']):
        out['done'] = True
    else:
        out['q'] = _quiz_view()
    return out


@app.post('/api/word/quiz/skip')
async def quiz_skip():
    if not _quiz_active():
        return {'ok': False, 'msg': '这轮测验已经答完了，点「完成」看评估'}
    q = _quiz['questions'][_quiz['i']]
    _quiz['transcript'].append({
        'question': q.get('question'), 'user_answer': None,
        'result': 'skipped', 'feedback': None,
    })
    return _quiz_advance({'result': 'skipped', 'feedback': '已跳过',
                          'answer': q.get('answer_hint', '')})


@app.post('/api/word/quiz/finish')
def quiz_finish():
    """诊断这轮测验、打熟练度分并写回生词本"""
    if not _quiz['transcript']:
        return {'ok': False, 'msg': '这轮没有作答记录，不打分'}
    joined = '\n'.join(
        f"题目：{t['question']} | 用户回答：{t['user_answer']} | "
        f"判定：{t['result']} | 反馈：{t['feedback']}"
        for t in _quiz['transcript'])
    data, source = engine.answer([
        {'role': 'system', 'content': review.PRACTICE_CONCLUSION_SYSTEM_PROMPT},
        {'role': 'user', 'content': f"以下是用户练习单词\"{_quiz['word']}\"的完整测验记录：\n\n{joined}"},
    ], module='word', temperature=0.2, structured='score')
    try:
        prof = data['proficiency']
        issue = data['issue']
        if type(prof) not in (int, float) or not 0 <= prof <= 5 or not isinstance(issue, str) or not issue.strip():
            raise ValueError()
        prof = round(prof, 1)
    except (TypeError, KeyError, ValueError):
        return {'ok': False, 'msg': '评估生成失败，这次不记熟练度'}

    saved = store.set_proficiency(_quiz['word'], prof, issue)
    word = _quiz['word']
    _quiz.update(questions=[], i=0, wrong=0, transcript=[])
    return {'ok': True, 'word': word, 'proficiency': prof, 'issue': issue, 'saved': saved, 'source': source}


@app.post('/api/word/save')
async def word_save(payload: dict = Body(...)):
    """把当前解析原样存进生词本（没追问过时用这个）"""
    word = (payload.get('word') or '').strip()
    usage = (payload.get('usage') or '').strip()
    if not word or not usage:
        return {'ok': False, 'msg': '没有可保存的内容'}
    if payload.get('only_new') and any(w.get('word', '').casefold() == word.casefold() for w in store.load_words()):
        return {'ok': True, 'action': 'exists'}
    action = store.save_word(word, usage)
    return {'ok': True, 'action': action, 'note': usage,
            'stars': store.extract_stars(usage)}


@app.post('/api/word/save-note')
def word_save_note(payload: dict = Body(...)):
    """追问过之后存：先用 REVIEW_WORDS_SYSTEM_PROMPT 把整段讨论总结成笔记。

    跟练习页一样，只要追问过就总结 —— 不然存进去的只是最后一条回复，
    前面问出来的东西全丢了。
    """
    word = (payload.get('word') or '').strip()
    _word_thread = _threads(payload).get('word', [])
    if not _word_thread or _word_thread[1]['content'].casefold() != word.casefold():
        return {'ok': False, 'msg': '词条已切换，请重新查询'}
    answers = [m['content'] for m in _word_thread if m['role'] == 'assistant']
    if not word or not answers:
        return {'ok': False, 'msg': '没有可保存的内容'}

    source = ''
    if len(answers) > 1:
        note, source = engine.answer(
            _word_thread + [{'role': 'user', 'content': prompts.NOTE_SYSTEM_PROMPT}],
            module='word', temperature=0.2)
        if not note:
            return {'ok': False, 'msg': '总结失败，原笔记未更改，请重试'}
    else:
        note = answers[-1]

    # 星级从**第一轮解析**里抽（answers[0]），不是从总结里抽 ——
    # REVIEW_WORDS_SYSTEM_PROMPT 不要求保留星级，总结完就没了
    stars = store.extract_stars(note) or store.extract_stars(answers[0])
    action = store.save_word(word, note, stars)
    return {'ok': True, 'action': action, 'summarized': len(answers) > 1,
            'note': note, 'source': source, 'stars': stars}


# ==================== 长难句 ====================

@app.post('/api/parse/analyze')
def parse_analyze(payload: dict = Body(...)):
    sentence = (payload.get('sentence') or '').strip()
    if not sentence:
        return ndjson(iter([{'error': '请先输入句子'}]))
    return _start(payload, 'parse', [
        {'role': 'system', 'content': prompts.PARSE_SYSTEM_PROMPT},
        {'role': 'user', 'content': sentence},
    ])


@app.post('/api/parse/save')
def parse_save(payload: dict = Body(...)):
    _parse_thread = _threads(payload).get('parse', [])
    if not _parse_thread or _parse_thread[-1]['role'] != 'assistant':
        return {'ok': False, 'msg': '还没有可保存的分析'}
    note, source = engine.answer(
        _parse_thread + [{'role': 'user', 'content': prompts.NOTE_SYSTEM_PROMPT}],
        module='parse', temperature=0.2)
    if not note:
        return {'ok': False, 'msg': '总结生成失败'}
    store.save_parse_note(note)
    return {'ok': True, 'note': note, 'source': source}


@app.post('/api/parse/review')
def parse_review(payload: dict = Body(default=None)):
    """跨多条笔记找共性困难，对应终端版 review_parse_summaries()"""
    notes = store.recent_md('parse', 10)
    if len(notes) < 2:
        return ndjson(iter([{'error': f'笔记太少（{len(notes)} 条），攒几条再复习'}]))
    joined = '\n\n---\n\n'.join(notes)
    messages = [
        {'role': 'system', 'content': review.REVIEW_PARSE_SYSTEM_PROMPT},
        {'role': 'user', 'content': f'以下是我过去的 {len(notes)} 条长难句分析笔记：\n\n{joined}'},
    ]
    module = 'archive' if (payload or {}).get('module') == 'archive' else 'parse'
    return ndjson(engine.stream_answer(messages, module=module, temperature=0.3))


# ==================== 英语答疑 ====================

def _discussion(payload):
    history = dialogs.messages(payload)
    if not history:
        return []
    system = prompts.CHAT_SYSTEM_PROMPT
    preference = str(payload.get('preference') or '').strip()[:1000]
    if preference:
        system += '\n用户的学习偏好：' + preference
    return [{'role': 'system', 'content': system}, *history]


@app.post('/api/chat/send')
def chat_send(payload: dict = Body(...)):
    discussion = _discussion(payload)
    if not discussion:
        return ndjson(iter([{'error': '请先输入问题'}]))
    return ndjson(engine.stream_answer(discussion, module='chat', temperature=0.35))


@app.post('/api/chat/save')
def chat_save(payload: dict = Body(...)):
    discussion = _discussion(payload)
    if not discussion or not any(m['role'] == 'assistant' for m in discussion):
        return {'ok': False, 'msg': '还没有完整回答可供总结'}
    note, source = engine.answer(
        discussion + [{'role': 'user', 'content': prompts.NOTE_SYSTEM_PROMPT}], module='chat', temperature=0.2)
    if not note:
        return {'ok': False, 'msg': '总结失败，请稍后重试'}
    store.save_chat_note(note)
    return {'ok': True, 'note': note, 'source': source}


@app.post('/api/lookup')
def lookup(payload: dict = Body(...)):
    word = (payload.get('word') or '').strip()
    if not word:
        return {'ok': False, 'msg': '请先选择英文'}
    context = str(payload.get('context') or '')[:800]
    explanation, source = engine.answer([
        {'role': 'system', 'content': prompts.LOOKUP_SYSTEM_PROMPT},
        {'role': 'user', 'content': f'所选：{word}\n上下文：{context}'}
    ], module=active_module(payload), temperature=0.2)
    if not explanation:
        return {'ok': False, 'msg': '暂时查不到释义，可重试或打开剑桥词典'}
    return {'ok': True, 'word': word, 'def': explanation, 'source': source}
