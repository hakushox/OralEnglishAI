"""测量独立本机组件握手后的进程开销，仅用于 macOS，不运行模型。"""
import json
import struct
import subprocess
import sys
from contextlib import ExitStack
from web.chrome_host import ORIGIN


def run():
    with ExitStack() as stack:
        hosts=[]
        for i in range(15):
            host = stack.enter_context(subprocess.Popen(
                [sys.executable,'-I','-B','web/chrome_host.py',ORIGIN],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL))
            stack.callback(host.terminate)
            hosts.append(str(host.pid))
            msg = b'{"type":"ping"}'
            host.stdin.write(struct.pack('=I',len(msg))+msg)
            host.stdin.flush()
            size, = struct.unpack('=I',host.stdout.read(4))
            assert json.loads(host.stdout.read(size))['ready']
            if len(hosts) in (1,5,15):
                raw=subprocess.check_output(['ps','-o','rss=','-p',','.join(hosts)])
                rss=sum(map(int,raw.split()))/1024
                print('模拟并存组件数',len(hosts),'合计常驻内存（含重复共享页）MiB',round(rss,1),flush=True)
                if rss>600:
                    break


if __name__=='__main__':
    run()
