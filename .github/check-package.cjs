// 直接启动打包产物，Windows ARM64 复用同一份 x64 包。
const {spawn} = require('node:child_process');
const {resolve} = require('node:path');
const {setTimeout: sleep} = require('node:timers/promises');

async function check() {
  const executable = process.platform === 'win32' ? 'SpeakNatural.exe' : 'SpeakNatural';
  const app = spawn(resolve('dist', 'SpeakNatural', executable), [], {
    stdio: 'inherit',
    env: {...process.env, SPEAKNATURAL_PORT:'8790', BROWSER:'true', HF_HUB_OFFLINE:'1'}
  });
  const base = 'http://127.0.0.1:8790';
  try {
    for (let i = 0; i < 90; i++) {
      if (app.exitCode !== null || app.signalCode) throw Error('应用提前退出');
      const home = await fetch(base, {signal:AbortSignal.timeout(3000)}).catch(() => null);
      if (!home) { await sleep(1000); continue; }
      if (!home.ok || !(await home.text()).includes('id="v-word"')) throw Error('单词首页异常');
      for (const path of ['/static/app.js','/static/review.js','/static/logo.svg','/api/archive?filter=all']) {
        const response = await fetch(base + path, {signal:AbortSignal.timeout(5000)});
        if (!response.ok) throw Error('访问失败 ' + path);
        if (path.startsWith('/api/') && !Array.isArray(await response.json())) throw Error('档案异常');
      }
      console.log('打包程序的首页、静态资源和档案接口均可用');
      return;
    }
    throw Error('打包程序未在规定时间内启动');
  } finally {
    app.kill();
  }
}
check().catch(error => { console.error(error); process.exitCode = 1; });
