"""仅使用固定样本。默认只验证本机模拟服务，真实对比须显式选择已部署的私测域名。"""
import argparse
import os
import re
from statistics import median
from time import perf_counter
import httpx
from worker.src.main import URL, payload, parse

SAMPLES = [['setback'], ['It took me a while to figure out why my printer kept stopping halfway through a job.'],
           ['Study options','Find a course','Research','About us','Campus life','Contact','Scholarships','How to apply']]


def run():
    parser = argparse.ArgumentParser()
    parser.add_argument('--host',help='已部署的私测 workers.dev 主机名，启用真实付费请求')
    args = parser.parse_args()
    if args.host and not re.fullmatch(r'speaknatural-pilot\.[a-z0-9-]+\.workers\.dev',args.host):
        parser.error('请使用私测 Worker 的完整主机名')
    endpoint = ('https://'+args.host if args.host else 'http://127.0.0.1:8766')+'/translate'
    model = os.getenv('GROQ_MODEL','llama-3.1-8b-instant')
    with httpx.Client(timeout=32,trust_env=False) as client:
        for texts in SAMPLES:
            timings={}
            for i in range(3):
                for direct in ([i%2==0,i%2!=0] if args.host else [False]):
                    name='直连' if direct else '中转' if args.host else '本机模拟'
                    token=os.environ['GROQ_API_KEY' if direct else 'PILOT_TOKEN']
                    body=payload(texts,model) if direct else {'texts':texts}
                    start=perf_counter()
                    r=client.post(URL if direct else endpoint,json=body,headers={'Authorization':'Bearer '+token})
                    elapsed=round((perf_counter()-start)*1000)
                    if r.status_code!=200:
                        raise SystemExit(f'{name}请求失败，状态码 {r.status_code}')
                    data=r.json()
                    if direct:
                        parse(data,len(texts))
                    elif data['source']!=(model if args.host else '模拟响应') or len(data['translations'])!=len(texts):
                        raise SystemExit('服务模式、模型或返回条数不匹配')
                    timings.setdefault(name,[]).append(elapsed)
            for name,times in timings.items():
                print(name,texts[0],times,'完整响应中位数',median(times),'毫秒')


if __name__=='__main__':
    run()
