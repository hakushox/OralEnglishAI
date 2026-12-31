"""模型策略独立于本地模型偏好，严格模式不能被请求参数绕过。"""
import json
from threading import RLock

import review
from web import models, runtime, store

MODULES = models.MODULES[1:]
MODES = ('smart', 'local', 'cloud')
_lock = RLock()


def cloud_options():
    return {p['name']: list(p['models']) for p in review.PROVIDERS}


def valid(data):
    if not isinstance(data, dict) or set(data) != {'mode', 'modules', 'cloud'}:
        return False
    modes, cloud = data['modules'], data['cloud']
    if data['mode'] not in (*MODES, 'custom') or not isinstance(modes, dict) or not isinstance(cloud, dict):
        return False
    if any(k not in MODULES or v not in (*MODES, 'local_first') for k, v in modes.items()):
        return False
    return all(k in models.MODULES and isinstance(v, str) and len(v) < 256 for k, v in cloud.items())


def path():
    return runtime.SAVE_DIR / 'model-routing.json'


def read():
    with _lock:
        if not path().exists():
            return {'mode': 'smart', 'modules': {}, 'cloud': {}}
        try:
            data = json.loads(path().read_text(encoding='utf-8'))
            if valid(data):
                return data
        except (OSError, ValueError):
            pass
        # 出错时禁止默认改成云端，避免违反用户的本地限制。
        return {'mode': 'local', 'modules': {}, 'cloud': {}, 'damaged': True}


def save(data):
    if not valid(data):
        return False
    choices = {'', 'auto'}
    for provider, names in cloud_options().items():
        choices.add(provider)
        choices.update(provider + '/' + name for name in names)
    if any(value not in choices for value in data['cloud'].values()):
        return False
    with _lock:
        store._write(path(), json.dumps(data, ensure_ascii=False, indent=2))
    return True


def resolve(module):
    data = read()
    mode = data['mode']
    cloud = data['cloud'].get('default', '')
    if mode == 'custom':
        mode = data['modules'].get(module, 'smart')
        cloud = data['cloud'].get(module) or cloud
    return mode, '' if cloud == 'auto' else cloud


def plan(module, local_first=False):
    mode, target = resolve(module)
    if mode == 'local':
        return (True,), ''
    if mode == 'cloud':
        return (False,), target
    if mode == 'local_first' or (local_first and not path().exists()):
        return (True, False), target
    return (False, True), target
