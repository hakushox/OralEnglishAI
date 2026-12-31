"""只探测本机 Ollama。偏好仅保存模型名，实际调用按模块独立解析。"""
import json
import platform
import re
import threading
from functools import lru_cache

import httpx

from web import runtime, store

HOST = 'http://127.0.0.1:11434'
MODULES = ('default', 'word', 'chat', 'practice', 'parse', 'archive')
_lock = threading.RLock()


def default_model():
    """首次安装与本地自动推荐共用同一型号。"""
    apple = platform.system() == 'Darwin' and platform.machine().lower() in ('arm64', 'aarch64')
    return 'qwen3.5:4b-mlx' if apple else 'qwen3.5:4b'


def rank(name):
    """同等条件优先推荐 4B，小内存设备避免自动加载最大的模型。"""
    apple = default_model().endswith('-mlx')
    lower = name.lower()
    mlx = bool(re.search(r'(^|[/:._-])mlx($|[/:._-])', lower))
    size = re.search(r'(\d+(?:\.\d+)?)b\b', lower)
    return (mlx != apple, lower not in ('qwen3.5:4b', 'qwen3.5:4b-mlx'),
            abs(float(size[1]) - 4) if size else 100, lower)


@lru_cache(maxsize=256)
def capabilities(name, digest):
    # 按内容摘要缓存。模型被替换后自动重新检测，连接错误不入缓存。
    response = httpx.post(HOST + '/api/show', json={'model': name}, timeout=3, trust_env=False)
    response.raise_for_status()
    data = response.json()
    if data.get('remote_host') or data.get('remote_model'):
        return ('remote',)
    return tuple(data.get('capabilities') or ())


def discover():
    try:
        response = httpx.get(HOST + '/api/tags', timeout=2, trust_env=False)
        response.raise_for_status()
        rows = response.json()['models']
        found = {}
        for row in rows:
            name = row.get('name') or row.get('model')
            if not name or row.get('remote_host') or re.search(r'[:-]cloud$', name, re.I):
                continue
            try:
                caps = capabilities(name, row.get('digest'))
            except (httpx.HTTPError, ValueError, TypeError, AttributeError):
                caps = ()
            if caps and 'completion' not in caps:
                continue
            if not caps and re.search(r'embed|rerank|^bge[-:]|^e5[-:]|bert', name, re.I):
                continue
            found[name] = caps
        return dict(sorted(found.items(), key=lambda item: rank(item[0])))
    except (httpx.HTTPError, ValueError, KeyError, TypeError, AttributeError):
        return None


def path():
    return runtime.SAVE_DIR / 'local-models.json'


def preferences():
    with _lock:
        if not path().exists():
            return {}
        try:
            data = json.loads(path().read_text(encoding='utf-8'))
            if isinstance(data, dict) and all(k in MODULES and isinstance(v, str) for k, v in data.items()):
                return data
        except (OSError, ValueError):
            pass
        raise store.ArchiveError('模型偏好无法读取')


def choose(catalog, prefs, module='default'):
    for key in (module, 'default'):
        if prefs.get(key) in catalog:
            return prefs[key]
    return next(iter(catalog), None)


def save(module, name, catalog):
    if module not in MODULES or not isinstance(name, str) or (name and name not in catalog):
        return False
    with _lock:
        prefs = preferences()
        if name:
            prefs[module] = name
        else:
            prefs.pop(module, None)
        store._write(path(), json.dumps(prefs, ensure_ascii=False, indent=2))
    return True
