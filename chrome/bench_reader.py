"""隔离 Chrome 模拟翻译。用 python -m chrome.bench_reader 运行。"""
from time import monotonic
from chrome.test_reader import ReaderPageTests as T


def measure():
    tabs = []
    try:
        for i in range(15):
            t = T()
            tabs.append(t)
            t.setUp()
            p = t.page
            p.wait_for_selector('footer a > span')
            p.evaluate("""() => {
              window.framesDrawn=0;
              const proto=CanvasRenderingContext2D.prototype,clear=proto.clearRect;
              proto.clearRect=function(...a){framesDrawn++;return clear.apply(this,a)};
              window.hiddenTab=false;
              Object.defineProperty(document,'hidden',{get:()=>hiddenTab});
            }""")
            if i == 0:
                p.evaluate("""() => {
                  window.delay=80; batches.length=0;
                  window.begin=performance.now();
                  document.body.insertAdjacentHTML('afterbegin','<nav>'+Array.from({length:48},(_,j)=>
                    '<a href="#">Option '+j+'</a>').join(' ')+'</nav>');
                }""")
                p.wait_for_function("document.querySelector('nav a > span')")
                first = p.evaluate('performance.now()-begin')
                p.wait_for_function("document.querySelectorAll('nav a > span').length===48")
                print('首条毫秒',round(first),'全部毫秒',round(p.evaluate('performance.now()-begin')),
                      '各批条数',p.evaluate('batches.map(x=>x.length)'),flush=True)
            else:
                p.evaluate("hiddenTab=true;document.dispatchEvent(new Event('visibilitychange'))")
            t.cdp = p.context.new_cdp_session(p)
            t.cdp.send('Performance.enable')
            if i in (0,4,14):
                def sample():
                    return [{m['name']:m['value'] for m in x.cdp.send('Performance.getMetrics')['metrics']} for x in tabs]
                frames = [x.page.evaluate('framesDrawn') for x in tabs]
                a = sample()
                start = monotonic()
                p.wait_for_timeout(3000)
                b = sample()
                elapsed = monotonic()-start
                draws = [x.page.evaluate('framesDrawn')-f for x,f in zip(tabs,frames)]
                print('页数',len(tabs),'渲染主线程占比%',round(sum(y['TaskDuration']-x['TaskDuration'] for x,y in zip(a,b))*100/elapsed,2),
                      'JS堆总量MiB',round(sum(y['JSHeapUsedSize'] for y in b)/1048576,1),
                      '前台绘制',draws[0],'后台绘制',sum(draws[1:]),flush=True)
        # 保留同一页面和浮窗，只停止动画，估计绘制本身的开销。
        tabs[0].page.emulate_media(reduced_motion='reduce')
        p.wait_for_timeout(300)
        a=sample()
        start=monotonic()
        p.wait_for_timeout(3000)
        b=sample()
        print('15 页停动画对照，渲染主线程占比%',round(sum(y['TaskDuration']-x['TaskDuration'] for x,y in zip(a,b))*100/(monotonic()-start),2))
    finally:
        for t in tabs:
            t.doCleanups()


if __name__ == '__main__':
    T.setUpClass()
    try:
        measure()
    finally:
        T.tearDownClass()
