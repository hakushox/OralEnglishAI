"""只使用操作系统的凭据存储，不回显密钥，也不回退到明文文件。"""
import json
import re
import sys
import threading

import review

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


def change(payload):
    name = payload.get('provider')
    if name not in NAMES:
        return {'ok': False, 'msg': '请选择云端平台。'}
    key, account = payload.get('key'), payload.get('account', '')
    remove = payload.get('remove') is True
    if not remove and not valid(name, key, account):
        return {'ok': False, 'msg': '请检查密钥格式，Cloudflare 还需要 32 位账户 ID。'}
    with _lock:
        try:
            backend = vault()
            service = 'SpeakNatural.' + name
            if remove:
                if backend.get_password(service, name) is not None:
                    backend.delete_password(service, name)
            else:
                backend.set_password(service, name, json.dumps([key, account if name == 'cloudflare' else '']))
        except Exception:
            return {'ok': False, 'msg': '无法写入系统凭据，请检查系统授权。未保存到本地文件。'}
    return {'ok': True}


def providers(*, only=None):
    """按请求生成客户端副本，不改动终端版的共享客户端和密钥。"""
    result, states = [], {}
    with _lock:
        for provider in review.PROVIDERS:
            name, client = provider['name'], provider['client']
            if name not in NAMES or (only and name != only):
                continue
            state = 'empty'
            try:
                raw = vault().get_password('SpeakNatural.' + name, name)
                if raw:
                    key, account = json.loads(raw)
                    if not valid(name, key, account):
                        raise ValueError()
                    url = ('https://api.groq.com/openai/v1' if name == 'groq' else
                           f'https://api.cloudflare.com/client/v4/accounts/{account}/ai/v1')
                    client = client.copy(api_key=key, base_url=url)
                    state = 'saved'
            except Exception:
                state = 'locked'
                if only:
                    # 扩展用户已拒绝，不能继续使用源码中的同名密钥。
                    states[name] = state
                    break
            if client.api_key and 'PLACEHOLDER-NO-CLOUD-KEY' not in client.api_key:
                result.append(dict(provider, client=client))
                if state != 'saved':
                    state = 'source'
            states[name] = state
    return result, states
