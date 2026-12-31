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
from itertools import chain

import ollama

import review
from web import credentials, models, prompts, routing, store, structured
from web.prompts import CORRECT_SINGLE_SYSTEM_PROMPT, CORRECTION_SYSTEM_PROMPT

# ---------- 本地模型 ----------

local = ollama.Client(host=models.HOST, timeout=120, trust_env=False)


# ---------- 云端 ----------

def _combos(providers=None):
    """把 PROVIDERS 拍平成 [(供应商名, client, 模型名), ...]，按配置顺序轮询"""
    if providers is None:
        providers = credentials.providers()[0]
    return [(p['name'], p['client'], m) for p in providers for m in p['models']]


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


def stream_cloud(messages, temperature=0.2, *, schema=None, target='', session=None):
    # 桌面端沿用单次读取。长会话按需请求下一家，已经输出正文后不跨平台拼接。
    if session is None:
        yield from _stream_clients(_combos(), messages, temperature, schema, target)
        return
    failure = '没有可用的云端密钥，请在设置中配置 Groq 或 Cloudflare'
    for providers in session.groups(target):
        for event in _stream_clients(_combos(providers), messages, temperature, schema, target):
            if 'error' in event:
                failure = event['error']
                break
            yield event
        else:
            return
    if session.denied:
        failure = '未获钥匙串授权，本页已暂停云端访问。可切换仅本地，或结束翻译后重新授权。'
    yield {'error': failure}


def _stream_clients(combos, messages, temperature, schema, target):
    """按顺序尝试每个供应商/模型，第一个能吐出内容的就用它。

    **为什么吐字之后就不再换供应商**：内容一旦 yield 给前端就收不回来了。
    如果 groq 吐了半句再挂，这时切 cloudflare 重来，用户屏幕上会变成
    「半句 groq + 一整句 cloudflare」。所以这里的策略是：
    先把第一个 chunk 取到手（这个阶段失败可以静默换下一家），
    一旦开始 yield 就锁定这家，中途断了只补一条 warn。
    """
    global _start
    if target:
        combos = [(name, client, model) for name, client, model in combos
                  if target in (name, name + '/' + model)]
    if not combos:
        yield {'error': '所选云端模型不可用，请检查平台密钥和模型设置' if target else
                        '没有可用的云端密钥，请在设置中配置 Groq 或 Cloudflare'}
        return

    failure = '云端模型没有返回内容'
    for i in range(len(combos)):
        pos = (_start + i) % len(combos)
        name, client, model = combos[pos]
        try:
            create = client.chat.completions.with_raw_response.create
            args = dict(model=model, messages=messages, temperature=temperature,
                        stream=True, **review.get_reasoning_kwargs(model))
            if schema:
                args['response_format'] = {'type': 'json_schema', 'json_schema': {
                    'name': 'learning_result', 'schema': schema}}
            try:
                raw = create(**args)
            except Exception as exc:
                if not schema or getattr(exc, 'status_code', None) not in (400, 422):
                    raise
                # 兼容不支持流式结构化输出的供应商，仍做相同的本机校验。
                args.pop('response_format')
                raw = create(**args)
            gen = _deltas(raw.parse())
            first = next(gen, None)          # 还没吐给前端，这里失败可以安全换下一家
        except Exception as e:
            status = getattr(e, 'status_code', None)
            failure = (f'{name} 授权失败，请检查密钥' if status in (401, 403) else
                       f'{name} 额度不足或请求过快' if status == 429 else
                       f'{name} 请求失败，请检查网络或模型服务')
            print(f'[engine] {name}/{model} 失败: {type(e).__name__}')
            continue

        if first is None:
            print(f'[engine] {name}/{model} 返回空内容，换下一家')
            continue

        _start = pos
        yield {'source': switched(source_label(name, model, raw.headers), failure if i else '')}
        yield {'delta': first}
        try:
            for piece in gen:
                yield {'delta': piece}
        except Exception as e:
            # 已经吐出去内容了，不能重来，只能告诉用户这次被截断了
            yield {'warn': f'（{name} 中途断流，内容可能不完整，请重试）'}
        return
    yield {'error': failure}


# ---------- 本地流式 ----------

def stream_local(messages, temperature=0.2, *, module='default', schema=None):
    catalog = models.discover()
    if not catalog:
        yield {'error': ('无法连接 Ollama，请打开后重新检测' if catalog is None else
                         '未检测到本地对话模型，请在设置中检查模型')}
        return
    try:
        prefs = models.preferences()
        model = models.choose(catalog, prefs, module)
        requested = prefs.get(module) or prefs.get('default')
    except store.ArchiveError:
        yield {'error': '本地模型设置无法读取，请检查 local-models.json 及其备份'}
        return
    started = False
    try:
        kwargs = {}
        if 'thinking' in catalog[model]:
            kwargs['think'] = False

        def chunks():
            return local.chat(model=model, messages=messages, options={'temperature': temperature},
                              stream=True, **kwargs)

        if schema:
            kwargs['format'] = schema
        try:
            stream = iter(chunks())
            first = next(stream, None)
        except ollama.ResponseError as exc:
            if not schema or exc.status_code not in (400, 422):
                raise
            kwargs['format'] = 'json'
            stream = iter(chunks())
            first = next(stream, None)
        for chunk in chain(() if first is None else (first,), stream):
            piece = chunk['message']['content']
            if not piece:
                continue
            if not started:
                started = True
                reason = '指定的本地模型不可用' if requested and requested != model else ''
                yield {'source': switched(f'本地 / {model}', reason)}
            yield {'delta': piece}
        if not started:
            yield {'error': f'{model} 没有返回正文，请重试或更换模型'}
    except Exception as e:
        if started:
            yield {'warn': '本地回答中断，请重试'}
        else:
            yield {'error': f'{model} 调用失败，请检查 Ollama 或更换模型'}
        print(f'[engine] 本地模型失败: {type(e).__name__}')
        return


# ---------- 组合：优先 + 兜底 ----------

def switched(origin, reason):
    if not origin or not reason:
        return origin
    if reason.startswith('没有可用的云端密钥'):
        reason = '无可用云端密钥'
    return origin + ' · 切换：' + reason.split('，')[0]


def stream_answer(messages, temperature=0.2, *, module='default'):
    # 仅在尚未输出正文时换来源。一次回答只读取一次模型策略。
    devices, target = routing.plan(module)
    errors = []
    for device in devices:
        events = (stream_local(messages, temperature, module=module) if device
                  else stream_cloud(messages, temperature, target=target))
        produced = False
        for event in events:
            if event.get('error'):
                errors.append(event['error'])
                continue
            if event.get('source') and errors:
                event = dict(event, source=switched(event['source'], errors[-1]))
            if event.get('delta'):
                produced = True
            yield event
        if produced:
            return
    yield {'error': '。'.join(errors) or '没有可用的模型，请检查设置'}


# ---------- 具体业务 ----------

def structured_answer(messages, kind, temperature, module, local_first=False):
    """每个来源至多生成两轮。先在同一来源内补缺，绝不拼接不同平台的答案。"""
    definition = structured.SCHEMAS[kind]
    problems = []
    partial, partial_source = {}, ''
    devices, target = routing.plan(module, local_first)
    for device in devices:
        reason = problems[-1] if problems else ''
        fields = {}
        previous_source = ''
        for attempt in range(2):
            missing = [key for key in definition['required'] if key not in fields]
            schema = definition
            request = messages
            if attempt:
                hint = prompts.structured_retry(kind, missing)
                request = [{**messages[0], 'content': messages[0]['content'] + '\n' + hint}, *messages[1:]]
                if fields:
                    schema = structured.record(**{key: structured.TEXT for key in missing})
            temp = temperature if not attempt else 0.0
            events = list(stream_local(request, temp, module=module, schema=schema) if device
                          else stream_cloud(request, temp, schema=schema, target=target))
            if not events:
                break
            failure = next((e['error'] for e in events if e.get('error')), None)
            if failure:
                problems.append(failure)
                break
            data, origin = with_source(events, collect_json)
            origin = switched(origin, reason)
            # 断流即使碰巧留下可解析的 JSON，也不能据此判题或保存。
            if kind == 'correction':
                valid = structured.correction_fields(data)
                if fields and previous_source.split(' · ')[0] == origin.split(' · ')[0]:
                    fields.update({k: valid[k] for k in missing if k in valid})
                elif len(valid) == 2:
                    return valid, origin, ''
                elif not fields:
                    fields = valid
                    previous_source = origin
                if len(fields) == 2:
                    return fields, origin, ''
                if fields and not partial:
                    partial, partial_source = fields.copy(), previous_source
            else:
                valid = structured.quiz_data(kind, data)
                if valid:
                    return valid, origin, ''
            # 仅记录预定义字段的类型，不记录用户原文、模型正文或未知字段名。
            types = ({k: type(data.get(k)).__name__ for k in schema['required']}
                     if isinstance(data, dict) else type(data).__name__)
            print(f'[engine] {kind} 第{attempt + 1}次校验未通过，字段类型 {types}')
            if attempt:
                problems.append(('本地' if device else '云端') + '模型未按格式返回完整结果')
    return partial or None, partial_source, '。'.join(problems) or '未收到完整结果'


def stream_correction(text, scene='日常口语', *, local_first=False):
    messages = [
        {'role': 'system', 'content': CORRECT_SINGLE_SYSTEM_PROMPT + '\n本次场景：' + scene},
        {'role': 'user', 'content': text},
    ]
    data, origin, problem = structured_answer(messages, 'correction', 0.15, 'practice', local_first)
    if problem:
        yield {'error': problem + '。原文已保留。', 'partial': data, 'source': origin}
        return
    yield {'source': origin, 'minimal': data['minimal'], 'delta': data['natural']}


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
    return ''.join(parts).strip() or None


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


class ModelUnavailable(Exception):
    """只携带可公开展示的模型调用错误。"""


def answer(messages, temperature=0.2, *, structured=None, module='default'):
    if structured:
        result, origin, problem = structured_answer(messages, structured, temperature, module)
        if problem and structured != 'grade':
            raise ModelUnavailable(problem)
        return result, origin
    events = list(stream_answer(messages, temperature, module=module))
    for event in events:
        if event.get('error') or event.get('warn'):
            raise ModelUnavailable(event.get('error') or event['warn'])
    return with_source(events, collect)
