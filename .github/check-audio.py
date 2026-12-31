"""真实解码浏览器同格式的 WebM/Opus 静音片段，无需下载识别模型。"""
from pathlib import Path
from faster_whisper.audio import decode_audio

samples = decode_audio(str(Path(__file__).with_name('voice.webm')))
if not 6200 <= len(samples) <= 6600:
    raise RuntimeError('WebM 音频解码长度异常')
print('WebM 解码通过')
