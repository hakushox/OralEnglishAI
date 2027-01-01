"""用本机已安装的 4B 模型检查真实分批表现，不访问个人设置。"""
import json
from time import monotonic
import httpx
from web.chrome_host import PROMPT
from web.structured import record, TEXT

labels = ['Study overview','Study with us','Discover UQ','Information for you',
          'Find a program or degree','Why choose UQ','International students','Browse study areas',
          'Life at UQ and accommodation','High school students','Study options','Campuses and facilities',
          'How to apply','Scholarships','Short courses','Contact']


def run():
    with httpx.Client(base_url='http://127.0.0.1:11434/api/',timeout=120,trust_env=False) as client:
        models = {m['name'] for m in client.get('tags').json()['models']}
        model = next(m for m in ['qwen3.5:4b-mlx','qwen3.5:4b'] if m in models)
        for size in [1,8,16,16,8]:
            start = monotonic()
            done = 0
            for i in range(0,1 if size==1 else len(labels),size):
                items = {f'p{j}':v for j,v in enumerate(labels[i:i+size])}
                r = client.post('chat',json=dict(model=model,stream=False,think=False,options={'temperature':0.1},
                    format=record(**dict.fromkeys(items,TEXT)),messages=[
                        dict(role='system',content=PROMPT),dict(role='user',content=json.dumps(items))]))
                result = json.loads(r.raise_for_status().json()['message']['content'])
                done += sum(bool(result.get(k,'').strip()) for k in items)
                print(list(result.values()),flush=True)
            print(model,'批量',size,'有效字段',done,'秒',round(monotonic()-start,2),flush=True)


if __name__ == '__main__':
    run()
