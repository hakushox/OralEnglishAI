"""只使用操作系统的凭据存储，不回显密钥，也不回退到明文文件。"""
import json
import re
import secrets
import sys
import threading

import review
from web import runtime

_lock = threading.RLock()
NAMES = ('groq', 'cloudflare')


def vault():
    if sys.platform == 'darwin':
        from keyring.backends.macOS import Keyring
        return Keyring()
    if sys.platform == 'win32':
        from keyring.backends.Windows import WinVaultKeyring
        return WinVaultKeyring()
    raise RuntimeError('当前系统不支持凭据存储')


def valid(name, key, account):
    return (name in NAMES and isinstance(key, str) and re.fullmatch(r'[!-~]{8,960}', key)
            and isinstance(account, str) and
            (name == 'groq' or re.fullmatch(r'[a-fA-F0-9]{32}', account)))


def _marker(name):
    return runtime.SAVE_DIR / ('cloud-enabled-' + name)


def revision(name):
    """只记录用户显式启用的随机版本号，探测状态时不访问钥匙串。"""
    try:
        value = _marker(name).read_text(encoding='ascii')
        return value if re.fullmatch('[0-9a-f]{32}', value) else ''
    except (OSError, ValueError):
        return ''


def status():
    states = dict.fromkeys(NAMES, 'empty')
    for provider in review.PROVIDERS:
        name = provider['name']
        if name in NAMES:
            if revision(name):
                states[name] = 'saved'
            elif _source(provider['client']):
                states[name] = 'source'
    return states


def _source(client):
    return client.api_key and 'PLACEHOLDER-NO-CLOUD-KEY' not in client.api_key


def _saved(backend, name):
    raw = backend.get_password('SpeakNatural.' + name, name)
    if not raw:
        return None
    key, account = json.loads(raw)
    if not valid(name, key, account):
        raise ValueError
    return key, account


def change(payload):
    name = payload.get('provider')
    if name not in NAMES:
        return {'ok': False, 'msg': '请选择云端平台。'}
    key, account = payload.get('key'), payload.get('account', '')
    remove = payload.get('remove') is True
    restore = payload.get('restore') is True
    if not (remove or restore) and not valid(name, key, account):
        return {'ok': False, 'msg': '请检查密钥格式，Cloudflare 还需要 32 位账户 ID。'}
    with _lock:
        try:
            backend = vault()
            service = 'SpeakNatural.' + name
            marker = _marker(name)
            if remove:
                if backend.get_password(service, name) is not None:
                    backend.delete_password(service, name)
                marker.unlink(missing_ok=True)
                return {'ok': True}
            if restore:
                if not _saved(backend, name):
                    return {'ok': False, 'msg': '系统中没有找到此平台的密钥，请先保存密钥。'}
            else:
                backend.set_password(service, name, json.dumps([key, account if name == 'cloudflare' else '']))
            temp = marker.with_suffix('.' + secrets.token_hex(6))
            temp.write_text(secrets.token_hex(16), encoding='ascii')
            temp.replace(marker)
        except Exception:
            return {'ok': False, 'msg': '未完成凭据设置，请检查系统授权和设置目录权限。'}
    return {'ok': True}


def providers(*, only=None):
    """按请求生成客户端副本，不改动终端版的共享客户端和密钥。"""
    result, states = [], {}
    with _lock:
        for provider in review.PROVIDERS:
            name, client = provider['name'], provider['client']
            if name not in NAMES or (only and name != only):
                continue
            states[name] = 'empty'
            if revision(name):
                try:
                    saved = _saved(vault(), name)
                    if not saved:
                        continue
                    key, account = saved
                    url = ('https://api.groq.com/openai/v1' if name == 'groq' else
                           f'https://api.cloudflare.com/client/v4/accounts/{account}/ai/v1')
                    client = client.copy(api_key=key, base_url=url)
                    states[name] = 'saved'
                except Exception:
                    states[name] = 'locked'
                    continue
            elif only or not _source(client):
                # 扩展仅能使用桌面端明确启用的系统凭据。
                continue
            else:
                states[name] = 'source'
            result.append(dict(provider, client=client))
    return result, states
