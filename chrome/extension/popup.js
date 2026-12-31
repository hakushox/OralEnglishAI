const $ = s => document.querySelector(s);
let tab, mode, status;
function select(value) {
  mode = value;
  for (const m of ['local','follow']) $('#'+m).setAttribute('aria-pressed',String(m === mode));
  $('#notice').textContent = mode === 'local'
    ? '只在本机翻译英文正文。请先启动 Ollama，无需打开 SpeakNatural 窗口。'
    : '点击翻译后，屏幕附近的英文正文可能发送至已配置的云端模型。敏感页面请选择仅本地。';
  $('#go').textContent = !status ? '翻译当前网页 ↓' :
    mode !== status.mode ? '切换模型并重新翻译' : status.error ? '重试翻译' : '继续双语阅读';
}
async function send(action) {
  return chrome.tabs.sendMessage(tab.id, {action,mode}, {frameId:0});
}
async function init() {
  $('[id=go]').disabled = true;
  [tab] = await chrome.tabs.query({active:true,currentWindow:true});
  if (!/^https?:/.test(tab.url || '')) throw Error();
  await chrome.scripting.executeScript({target:{tabId:tab.id},files:['reader.js']});
  status = await send('status');
  select(status?.mode || (await chrome.storage.local.get('mode')).mode || 'follow');
  $('#go').disabled = false;
  $('footer').hidden = !status;
  $('#toggle').textContent = status?.paused ? '显示双语' : '只看原文';
  $('#info').textContent = status?.message || '只读取本页正文，跳过表单、代码和表格。';
}
for (const el of document.querySelectorAll('button')) {
  el.title = el.dataset.tip;
  el.onclick = async () => {
    el.blur();
    if (['local','follow'].includes(el.id)) return select(el.id);
    try {
      if (el.id === 'go') await chrome.storage.local.set({mode});
      await send(el.id);
      window.close();
    } catch { $('#info').textContent = '页面已变化，请刷新后再试。'; }
  };
}
init().catch(() => { $('#info').textContent = '请在普通网页中打开，浏览器内部页面和扩展商店不支持翻译。'; });
