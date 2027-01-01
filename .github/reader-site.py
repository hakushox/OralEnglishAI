"""仅由 Windows 安装版的同目录独立 Chrome 入口执行。"""
import os
import sys

if os.path.basename(sys.executable).lower() == 'speaknaturalhost.exe':
    # 内嵌解释器在 site 初始化阶段尚未运行脚本，首个位置参数是扩展来源。
    code = 1
    try:
        from web.reader_bridge import native_main
        code = native_main(sys.argv)
    finally:
        os._exit(code)
