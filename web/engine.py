"""
浏览器版的模型调用层 —— 流式（生成器）版本。

跟终端版 review.py:call_cloud_with_fallback() 是两份独立实现，故意不复用：
那个函数返回完整字符串、内部直接 console.print，改成生成器会破坏它 17 个调用点，
而且重试语义会出错（见下面「为什么吐字之后就不再换供应商」）。

这里只**只读**地用 review.py 的 PROVIDERS 配置和几个纯函数，
不调用它有状态的 switch_model()，免得跟终端版共享全局下标。

事件协议（统一 yield dict，由 server.py 转成 NDJSON）：
    {'source': 'groq/qwen...'}  本次实际用的供应商，前端可显示也可忽略
    {'delta':  '片段文本'}       正文，逐块累加
    {'warn':   '提示'}           中途出问题但已有部分内容
    {'error':  '提示'}           彻底失败，没有任何正文
"""

import re

import ollama

import review
from ollama_setup import check_model_installed
from web.prompts import CORRECT_SINGLE_SYSTEM_PROMPT, CORRECTION_SYSTEM_PROMPT

# ---------- 本地模型 ----------

_local_model = None
_local_checked = False


def set_local_model(name):
    global _local_model, _local_checked
    _local_model, _local_checked = name, True


def get_local_model():
    """返回可用的本地 ollama 模型名，没有就返回 None。

    不能用 ollama_setup.ensure_ollama_ready() —— 它有 input() 和 sys.exit()，
    在服务进程里会直接把服务搞挂。check_model_installed() 是纯 subprocess，安全。
    """
    global _local_model, _local_checked
    if not _local_checked:
        try:
            _local_model = check_model_installed()
        except Exception:
            _local_model = None
        _local_checked = True
        print(f'[engine] 本地模型: {_local_model or "不可用"}')
    return _local_model


# ---------- 云端 ----------

def _combos():
    """把 PROVIDERS 拍平成 [(供应商名, client, 模型名), ...]，按配置顺序轮询"""
    return [(p['name'], p['client'], m) for p in review.PROVIDERS for m in p['models']
            if p['client'].api_key and 'PLACEHOLDER-NO-CLOUD-KEY' not in p['client'].api_key]


_start = 0   # 上次成功的位置，下次从这儿开始，避免每次都从挂掉的那家试起


def _deltas(stream):
    for chunk in stream:
        try:
            piece = chunk.choices[0].delta.content
        except (IndexError, AttributeError):
            continue
        if piece:
            yield piece


def source_label(name, model, headers):
    """只取本次响应中明确有口径的额度。未知或缺失不能按零处理。"""
    parts = [f'{name} / {model}']
    if name == 'groq':
        for key, unit in [('requests', '次/日'), ('tokens', 'T/分')]:
            value = str(headers.get('x-ratelimit-remaining-' + key, '')).strip()
            if value.isdecimal():
                parts.append(f'余 {value}{unit}')
                reset = str(headers.get('x-ratelimit-reset-' + key, '')).strip()
                if re.fullmatch(r'(?:[0-9]+(?:\.[0-9]+)?(?:ms|s|m|h|d))+', reset):
                    parts[-1] += f'（重置需 {reset}）'
    return ' · '.join(parts)


def stream_cloud(messages, temperature=0.2):
    """按顺序尝试每个供应商/模型，第一个能吐出内容的就用它。

    **为什么吐字之后就不再换供应商**：内容一旦 yield 给前端就收不回来了。
    如果 groq 吐了半句再挂，这时切 cloudflare 重来，用户屏幕上会变成
    「半句 groq + 一整句 cloudflare」。所以这里的策略是：
    先把第一个 chunk 取到手（这个阶段失败可以静默换下一家），
    一旦开始 yield 就锁定这家，中途断了只补一条 warn。
    """
    global _start
    combos = _combos()
    if not combos:
        return

    for i in range(len(combos)):
        pos = (_start + i) % len(combos)
        name, client, model = combos[pos]
        try:
            raw = client.chat.completions.with_raw_response.create(
                model=model,
                messages=messages,
                temperature=temperature,
                stream=True,
                **review.get_reasoning_kwargs(model),
            )
            gen = _deltas(raw.parse())
            first = next(gen, None)          # 还没吐给前端，这里失败可以安全换下一家
        except Exception as e:
            print(f'[engine] {name}/{model} 失败: {type(e).__name__}')
            continue

        if first is None:
            print(f'[engine] {name}/{model} 返回空内容，换下一家')
            continue

        _start = pos
        yield {'source': source_label(name, model, raw.headers)}
        yield {'delta': first}
        try:
            for piece in gen:
                yield {'delta': piece}
        except Exception as e:
            # 已经吐出去内容了，不能重来，只能告诉用户这次被截断了
            yield {'warn': f'（{name} 中途断流，内容可能不完整，请重试）'}
        return


# ---------- 本地流式 ----------

def stream_local(messages, temperature=0.2):
    model = get_local_model()
    if model is None:
        return
    started = False
    try:
        stream = ollama.chat(
            model=model,
            messages=messages,
            think=False,
            options={'temperature': temperature},
            stream=True,
        )
        for chunk in stream:
            piece = chunk['message']['content']
            if not piece:
                continue
            if not started:
                started = True
                yield {'source': f'本地 / {model}'}
            yield {'delta': piece}
    except Exception as e:
        if started:
            yield {'warn': '本地回答中断，请重试'}
        print(f'[engine] 本地模型失败: {type(e).__name__}')
        return


# ---------- 组合：优先 + 兜底 ----------

def _with_fallback(*factories):
    """依次尝试若干个来源，谁先吐出正文就用谁；全都没内容才报错。

    注意 factories 传的是「无参函数」不是生成器对象 —— 生成器一旦创建就开始占资源，
    而且只能消费一次，必须等轮到它了再现造。
    """
    for factory in factories:
        produced = False
        for event in factory():
            if event.get('delta'):
                produced = True
            yield event
        if produced:
            return
    yield {'error': '（生成失败，云端和本地模型均不可用）'}


def stream_answer(messages, temperature=0.2):
    """通用问答：云端优先 + 本地兜底（CLAUDE.md 的硬约定）"""
    return _with_fallback(
        lambda: stream_cloud(messages, temperature),
        lambda: stream_local(messages, temperature),
    )


# ---------- 具体业务 ----------

def stream_correction(text, scene='日常口语', *, local_first=False):
    """先验证两版输出，防止把残缺 JSON 当成英文朗读或存档。"""
    messages = [
        {'role': 'system', 'content': CORRECT_SINGLE_SYSTEM_PROMPT + '\n本次场景：' + scene},
        {'role': 'user', 'content': text},
    ]
    order = (stream_local, stream_cloud) if local_first else (stream_cloud, stream_local)
    for source in order:
        result, origin = with_source(source(messages, 0.15), collect_json)
        if isinstance(result, dict) and all(isinstance(result.get(k), str) and result[k].strip()
                                            for k in ('minimal', 'natural')):
            yield {'source': origin, 'minimal': result['minimal'].strip(),
                   'delta': result['natural'].strip()}
            return
    yield {'error': '没能生成完整的批改，原文已保留，请重试'}


def collect(events):
    """把事件流抽干、拼成完整字符串。

    用在「先总结再存档」这类不需要流式展示、只要最终结果的场景。
    没有正文就返回 None，让调用方自己决定兜底。
    """
    parts = []
    for event in events:
        if event.get('error') or event.get('warn'):
            return None
        if event.get('delta'):
            parts.append(event['delta'])
    return ''.join(parts) if parts else None


def collect_json(events):
    """抽干事件流并解析成 JSON。

    模型经常把 JSON 包在 ```json 围栏里，或者前后带一句废话，
    所以先剥围栏、再退一步找最外层的花括号。
    解析不出来返回 None，由调用方兜底 —— 不要让整个流程卡死在一次格式抽风上。
    """
    import json
    raw = collect(events)
    if not raw:
        return None
    cleaned = re.sub(r'```(?:json)?', '', raw).strip()
    try:
        return json.loads(cleaned)
    except json.JSONDecodeError:
        pass
    m = re.search(r'\{[\s\S]*\}', cleaned)      # 前后夹了废话时，抠出最外层大括号
    if m:
        try:
            return json.loads(m.group(0))
        except json.JSONDecodeError:
            pass
    print('[engine] 模型未返回有效的结构化结果')
    return None


def build_why_messages(draft, revised, minimal, scene):
    """开一条「为什么这么改」的独立对话线索，对应终端版的 ask_why_fixed_thread()"""
    import json
    return [
        {'role': 'system', 'content': CORRECTION_SYSTEM_PROMPT},
        {'role': 'user', 'content': json.dumps(
            {'draft': draft, 'natural': revised, 'minimal': minimal, 'scene': scene}, ensure_ascii=False)},
    ]

def with_source(events, reader):
    """非流式结果也携带生成它的来源，避免并发请求共享额度。"""
    origin = ''

    def capture():
        nonlocal origin
        for event in events:
            if event.get('source'):
                origin = event['source']
            yield event

    return reader(capture()), origin


def answer(messages, temperature=0.2, *, structured=False):
    return with_source(stream_answer(messages, temperature), collect_json if structured else collect)
