"""批改与测验的输出约束。即使模型服务忽略约束，也必须在本机逐项校验。"""
import re


def record(**fields):
    return {'type': 'object', 'properties': fields, 'required': list(fields),
            'additionalProperties': False}


TEXT = {'type': 'string', 'minLength': 1}
CORRECTION = record(minimal=TEXT, natural=TEXT)
QUESTION = record(type={'type': 'string', 'enum': ['fill_blank', 'translation']},
                  explanation=TEXT, question=TEXT, answer_hint=TEXT)
SCHEMAS = {
    'correction': CORRECTION,
    'questions': record(questions={'type': 'array', 'items': QUESTION, 'minItems': 2, 'maxItems': 3}),
    'grade': record(result={'type': 'string', 'enum': ['correct', 'close', 'wrong']},
                    feedback=TEXT, correct_answer={'type': 'string'}),
    'score': record(proficiency={'type': 'number', 'minimum': 0, 'maximum': 5}, issue=TEXT),
}


def text(value):
    return value.strip() if isinstance(value, str) else ''


def correction_fields(data):
    """只接收含义明确的两版文本，绝不拿一版冒充另一版。"""
    if not isinstance(data, dict):
        return {}
    fields = {}
    for key, aliases in [('minimal', ('minimal', 'minimal_change', '最小修改', '最小修改版')),
                         ('natural', ('natural', 'natural_expression', '地道表达', '地道版'))]:
        for alias in aliases:
            value = text(data.get(alias))
            if value and re.search('[a-zA-Z]', value) and not value.startswith(('{', '[', '```')):
                fields[key] = value
                break
    return fields


def quiz_data(kind, data):
    if not isinstance(data, dict):
        return None
    if kind == 'questions':
        rows = data.get('questions')
        if not isinstance(rows, list) or not 2 <= len(rows) <= 3:
            return None
        questions = []
        for row in rows:
            if not isinstance(row, dict):
                return None
            item = {k: text(row.get(k)) for k in QUESTION['required']}
            item['type'] = item['type'].lower().replace(' ', '_')
            if not all(item.values()) or item['type'] not in QUESTION['properties']['type']['enum']:
                return None
            questions.append(item)
        if len({q['type'] for q in questions}) == 2:
            return {'questions': questions}
    elif kind == 'grade':
        result, feedback = text(data.get('result')).lower(), text(data.get('feedback'))
        if result in SCHEMAS[kind]['properties']['result']['enum'] and feedback:
            return {'result': result, 'feedback': feedback, 'correct_answer': text(data.get('correct_answer'))}
    elif kind == 'score':
        value, issue = data.get('proficiency'), text(data.get('issue'))
        if isinstance(value, str) and re.fullmatch(r'[0-5](?:\.\d+)?', value.strip()):
            value = float(value)
        if type(value) in (float, int) and 0 <= value <= 5 and issue:
            return {'proficiency': value, 'issue': issue}
    return None
