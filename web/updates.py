"""从固定仓库获取稳定版。仅在用户确认后下载并打开系统安装程序。"""
import hashlib
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
from pathlib import Path

import httpx
from fastapi import APIRouter, Body, Depends

from web import bundle, runtime
from web.version import VERSION

REPO = 'hakushox/OralEnglishAI'
LATEST = f'https://api.github.com/repos/{REPO}/releases/latest'
router = APIRouter(prefix='/api/update', dependencies=[Depends(runtime.require_local)])
installing = threading.Lock()


def select_release(data, platform):
    tag = data['tag_name']
    if not re.fullmatch(r'v\d+\.\d+\.\d+', tag) or data.get('draft') or data.get('prerelease'):
        raise ValueError('非稳定版')
    if tuple(map(int, tag[1:].split('.'))) <= tuple(map(int, VERSION.split('.'))):
        return None
    suffix = {'darwin': 'macOS-arm64.dmg', 'win32': 'Windows-x64.exe'}[platform]
    name = f'SpeakNatural-{tag}-{suffix}'
    url = f'https://github.com/{REPO}/releases/download/{tag}/{name}'
    for asset in data['assets']:
        if asset['name'] != name or asset['browser_download_url'] != url:
            continue
        digest = asset.get('digest') or ''
        if re.fullmatch(r'sha256:[0-9a-f]{64}', digest) and 0 < asset['size'] < 1024**3:
            return dict(tag=tag, name=name, url=url, size=asset['size'], digest=digest[7:])
    raise ValueError('缺少匹配且可校验的安装包')


def latest():
    res = httpx.get(LATEST, timeout=12)
    res.raise_for_status()
    return select_release(res.json(), sys.platform)


def download(asset, destination):
    h = hashlib.sha256()
    count = 0
    with httpx.stream('GET', asset['url'], follow_redirects=True, timeout=45) as response:
        response.raise_for_status()
        if response.url.scheme != 'https':
            raise ValueError('下载地址异常')
        with destination.open('xb') as out:
            for chunk in response.iter_bytes():
                count += len(chunk)
                if count > asset['size']:
                    raise ValueError('下载大小异常')
                h.update(chunk)
                out.write(chunk)
    if count != asset['size'] or h.hexdigest() != asset['digest']:
        raise ValueError('校验失败')


@router.post('/check')
def check():
    try:
        asset = latest()
        return dict(ok=True, tag=asset['tag'] if asset else '', size=asset['size'] if asset else 0)
    except Exception:
        return dict(ok=False, msg='暂时无法核实最新安装包，请稍后重试或查看发布页。')


@router.post('/install')
def install(payload: dict = Body(...)):
    if not bundle.installed() or runtime.shutdown is None:
        return dict(ok=False, msg='源码版请通过 Git 更新。')
    if not installing.acquire(blocking=False):
        return dict(ok=False, msg='更新正在进行。')
    folder = None
    try:
        asset = latest()
        if not asset or asset['tag'] != payload.get('tag'):
            return dict(ok=False, msg='发布版本已变化，请重新检查并确认。')
        folder = Path(tempfile.mkdtemp(prefix='SpeakNatural-'))
        target = folder / asset['name']
        download(asset, target)
        if sys.platform == 'darwin':
            subprocess.run(['/usr/bin/open', str(target)], check=True, timeout=20)
        else:
            os.startfile(str(target))
        # 由系统安装器替换，程序自身不覆盖或删除任何旧文件。
        threading.Timer(1.5, runtime.shutdown).start()
        folder = None
        return dict(ok=True)
    except Exception:
        return dict(ok=False, msg='下载、校验或打开安装包失败，当前版本保持不变。')
    finally:
        if folder:
            shutil.rmtree(folder, ignore_errors=True)
        installing.release()
