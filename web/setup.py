"""本机环境探测与经用户确认的可选下载。"""
import sys
import threading

import httpx
import ollama
from fastapi import APIRouter, Depends

from ollama_setup import MODEL_KEYWORD
from web import engine, runtime, stt

router = APIRouter()
local = ollama.Client(host='http://127.0.0.1:11434', timeout=120, trust_env=False)
pulling = threading.Lock()
progress = {'phase': 'idle', 'message': ''}


@router.get('/api/runtime')
def information():
    return runtime.info()


@router.post('/api/activate', dependencies=[Depends(runtime.require_local)])
def activate_window():
    if runtime.activate:
        runtime.activate()
        return {'ok': True}
    return {'ok': False}


@router.post('/api/exit', dependencies=[Depends(runtime.require_local)])
def exit_app():
    if runtime.shutdown:
        threading.Timer(0.6, runtime.shutdown).start()
        return {'ok': True}
    return {'ok': False, 'msg': '请在启动窗口按 Ctrl+C 退出'}


@router.post('/api/voice/enable', dependencies=[Depends(runtime.require_local)])
def enable_voice():
    stt.warm()
    return {'ok': True, 'stt': stt.status()}


def detect():
    try:
        response = httpx.get('http://127.0.0.1:11434/api/tags', timeout=2, trust_env=False)
        response.raise_for_status()
        names = [m.get('name') for m in response.json()['models']]
    except (httpx.HTTPError, ValueError, KeyError, TypeError, AttributeError):
        engine.set_local_model(None)
        return False
    engine.set_local_model(MODEL_KEYWORD if MODEL_KEYWORD in names else None)
    return True


def pull():
    global progress
    try:
        for row in local.pull(MODEL_KEYWORD, stream=True):
            total = row.get('total')
            percent = f" {int(100 * (row.get('completed') or 0) / total)}%" if total else ''
            progress = {'phase': 'pulling', 'message': '正在安装本地模型' + percent}
        if not detect() or not engine.get_local_model():
            raise RuntimeError()
        progress = {'phase': 'ready', 'message': '本地模型已就绪'}
    except Exception:
        progress = {'phase': 'error', 'message': '模型下载失败。请检查网络、磁盘空间及 Ollama 版本后重试。'}
    finally:
        pulling.release()


@router.post('/api/model/install', dependencies=[Depends(runtime.require_local)])
def install_model():
    global progress
    if not detect():
        return {'ok': False, 'msg': '请先安装并打开 Ollama，再点击重新检测。'}
    if not engine.get_local_model() and pulling.acquire(blocking=False):
        progress = {'phase': 'pulling', 'message': '正在连接模型仓库…'}
        threading.Thread(target=pull, daemon=True).start()
    return {'ok': True}


def environment():
    running = detect() if not pulling.locked() else True
    return {'stt': stt.status(), 'local_model': engine.get_local_model() if running else None,
            'ollama': running, 'model': MODEL_KEYWORD, 'pull': progress,
            'system': {'darwin': 'mac', 'win32': 'windows'}.get(sys.platform, 'linux')}
