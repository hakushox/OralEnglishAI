"""本机环境探测与经用户确认的可选下载。"""
import sys
import threading

import ollama
from fastapi import APIRouter, Depends

from web import credentials, models, routing, runtime, store, stt

router = APIRouter()
local = ollama.Client(host='http://127.0.0.1:11434', timeout=120, trust_env=False)
pulling = threading.Lock()
progress = {'phase': 'idle', 'message': ''}


@router.get('/api/runtime')
def information():
    return runtime.info()


@router.post('/api/activate', dependencies=[Depends(runtime.require_local)])
def activate_window(learning: bool = False):
    if runtime.activate:
        if learning:
            runtime.learning = True
        runtime.activate()
        return {'ok': True}
    return {'ok': False}


@router.post('/api/reader/connect', dependencies=[Depends(runtime.require_local)])
def connect_reader():
    from web.reader_bridge import connect
    try:
        if runtime.desktop_mode and connect():
            return {'ok': True}
    except (OSError, ValueError):
        pass
    return {'ok': False, 'msg': '未能连接，请检查应用安装位置及文件权限。'}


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
    return models.discover()


@router.post('/api/model/routing', dependencies=[Depends(runtime.require_local)])
def save_routing(payload: dict):
    try:
        if routing.save(payload):
            return {'ok': True}
    except OSError:
        return {'ok': False, 'msg': '模型策略保存失败，请检查目录权限。'}
    return {'ok': False, 'msg': '策略或所选模型不可用，请重新检测。'}


@router.post('/api/model/select', dependencies=[Depends(runtime.require_local)])
def select_model(payload: dict):
    try:
        if models.save(payload.get('module'), payload.get('name'), detect() or {}):
            return {'ok': True}
    except store.ArchiveError:
        return {'ok': False, 'msg': '模型设置无法读取，请检查 local-models.json 及备份。'}
    except OSError:
        return {'ok': False, 'msg': '无法写入模型偏好，请检查目录权限。'}
    return {'ok': False, 'msg': '模型已不可用，请重新检测。'}


@router.post('/api/cloud/credentials', dependencies=[Depends(runtime.require_local)])
def cloud_credentials(payload: dict):
    return credentials.change(payload)


def pull():
    global progress
    model = models.default_model()
    try:
        for row in local.pull(model, stream=True):
            total = row.get('total')
            percent = f" {int(100 * (row.get('completed') or 0) / total)}%" if total else ''
            progress = {'phase': 'pulling', 'message': '正在安装本地模型' + percent}
        if model not in (detect() or {}):
            raise RuntimeError()
        progress = {'phase': 'ready', 'message': '本地模型已就绪'}
    except Exception:
        progress = {'phase': 'error', 'message': '模型下载失败。请检查网络、磁盘空间及 Ollama 版本后重试。'}
    finally:
        pulling.release()


@router.post('/api/model/install', dependencies=[Depends(runtime.require_local)])
def install_model():
    global progress
    catalog = detect()
    if catalog is None:
        return {'ok': False, 'msg': '请先安装并打开 Ollama，再点击重新检测。'}
    if not catalog and pulling.acquire(blocking=False):
        progress = {'phase': 'pulling', 'message': '正在连接模型仓库…'}
        threading.Thread(target=pull, daemon=True).start()
    return {'ok': True}


def environment():
    catalog = detect()
    try:
        prefs = models.preferences()
    except store.ArchiveError:
        prefs = {}
    available = catalog or {}
    return {'stt': stt.status(), 'local_model': models.choose(available, prefs),
            'routing': routing.read(), 'legacy_order': not routing.path().exists(), 'cloud_models': routing.cloud_options(),
            'models': list(available), 'preferences': prefs, 'cloud': credentials.status(),
            'ollama': catalog is not None, 'model': models.default_model(), 'pull': progress,
            'system': {'darwin': 'mac', 'win32': 'windows'}.get(sys.platform, 'linux')}
