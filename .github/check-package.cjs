// 直接启动打包产物，Windows ARM64 复用同一份 x64 包。
const {spawn,spawnSync} = require('node:child_process');
const {resolve} = require('node:path');
const {setTimeout: sleep} = require('node:timers/promises');

async function check() {
  const win = process.platform === 'win32';
  const executable = win ? resolve(process.env.SN_INSTALL_DIR, 'pythonw.exe') : resolve('dist/SpeakNatural.app/Contents/MacOS/SpeakNatural');
  const args = win ? ['-B', resolve(process.env.SN_INSTALL_DIR, 'run_web.py')] : [];
  // 使用真正随包分发的入口，通过管道模拟 Chrome 握手，不注册或打开浏览器。
  const host=win?resolve(process.env.SN_INSTALL_DIR,'SpeakNaturalHost.exe'):executable;
  const request=Buffer.from(JSON.stringify({type:'ping'}));
  const size=Buffer.alloc(4);
  size.writeUInt32LE(request.length);
  const result=spawnSync(host,['chrome-extension://odjcigkhpiaafhmhmlbjemeicidegeld/'],{
    input:Buffer.concat([size,request]),timeout:45000,windowsHide:true
  });
  if(result.status!==0 || result.stdout.length<4 ||
      result.stdout.readUInt32LE()!==result.stdout.length-4 ||
      !JSON.parse(result.stdout.subarray(4).toString()).ready) throw Error('安装版 Chrome 组件握手失败');
  const app = spawn(executable, args, {
    stdio: 'inherit',
    env: {...process.env, SPEAKNATURAL_PORT:'8790', BROWSER:'true', HF_HUB_OFFLINE:'1'}
  });
  const base = 'http://127.0.0.1:8790';
  try {
    const deadline = Date.now() + 120000;
    while (Date.now() < deadline) {
      if (app.exitCode !== null || app.signalCode) throw Error('应用提前退出');
      // 冷启动可能先响应请求头，等首页正文读完才算就绪。
      const home = await fetch(base, {signal:AbortSignal.timeout(15000)})
        .then(response => response.ok ? response.text() : null).catch(() => null);
      if (home === null) { await sleep(1000); continue; }
      if (!home.includes('id="v-word"')) throw Error('单词首页异常');
      for (const path of ['/static/app.js','/static/review.js','/static/tray.png','/api/archive?filter=all']) {
        const response = await fetch(base + path, {signal:AbortSignal.timeout(20000)});
        if (!response.ok) throw Error('访问失败 ' + path);
        const body = await response.text();
        if (!body.length) throw Error('内容为空 ' + path);
        if (path.startsWith('/api/') && !Array.isArray(JSON.parse(body))) throw Error('档案异常');
      }
      const runtime = await (await fetch(base + '/api/runtime')).json();
      const env = await (await fetch(base + '/api/env')).json();
      if (!runtime.installed || env.stt.phase !== 'idle') throw Error('版本标识或语音初始状态异常');
      console.log('打包程序的首页、静态资源和档案接口均可用');
      return;
    }
    throw Error('打包程序未在规定时间内启动');
  } finally {
    app.kill();
  }
}
check().catch(error => { console.error(error); process.exitCode = 1; });
