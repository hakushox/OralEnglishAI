const $ = s => document.querySelector(s);
let tab, mode, status, policy;
function select(value) {
  mode = value;
  for (const m of ['local','follow','cloud']) $('#'+m).setAttribute('aria-pressed',String(m === mode));
  $('#notice').textContent = mode === 'local'
    ? '只在本机翻译英文内容。请先启动 Ollama，无需打开 SpeakNatural 窗口。'
    : !policy?.cloud ? '仅使用本机 Ollama。' + $('#cloud').title
    : mode === 'cloud' || !policy.localFallback ? '附近英文将发送至已启用的云端，失败时停止。'
    : '按桌面端策略翻译，附近英文可能发送至已启用的云端。敏感页面请选择仅本地。';
  $('#go').textContent = !status ? '全页翻译 ↓' :
    (mode === 'follow' && !policy?.cloud ? 'local' : mode) !== status.mode ? '按新设置重新翻译' : status.error ? '重试翻译' : '继续双语阅读';
}
async function send(action) {
  const effective = mode === 'follow' && !policy?.cloud ? 'local' : mode;
  return chrome.tabs.sendMessage(tab.id, {action,mode:effective}, {frameId:0});
}
async function init() {
  $('[id=go]').disabled = true;
  [tab] = await chrome.tabs.query({active:true,currentWindow:true});
  if (!/^https?:/.test(tab.url || '')) throw Error();
  await chrome.scripting.executeScript({target:{tabId:tab.id},files:['owl.js','reader.js']});
  status = await send('status');
  const key = 'navigation:' + new URL(tab.url).origin;
  const prefs = await chrome.storage.local.get(['mode',key]);
  $('#reuse').checked = !!prefs[key];
  $('#reuse').onchange = () => chrome.runtime.sendMessage({cacheSite:key,enable:$('#reuse').checked});
  $('#stats').textContent = '本页翻译批次 ' + (status?.batches || 0) + ' · 导航缓存命中 ' + (status?.hits || 0) + ' 条（不含模型内部重试）';
  $('#notice').textContent = '正在检查桌面端设置…';
  policy = await chrome.runtime.sendNativeMessage('com.speaknatural.reader',{type:'status'}).catch(()=>null);
  $('#cloud').disabled = !policy?.cloud;
  $('#cloud').title = policy?.cloud ? '只使用已启用的云端模型' : (policy?.reason || '未连接到新版翻译组件，请检查本机注册。');
  $('#cloud').textContent = policy?.cloud ? '仅云端' : '仅云端 🔒';
  const requested = status?.mode || prefs.mode || 'follow';
  select(requested === 'cloud' && !policy?.cloud ? 'local' : requested);
  $('#go').disabled = false;
  $('#tools').disabled = false;
  $('#tools').hidden = !!status;
  $('footer').hidden = !status;
  $('#toggle').textContent = status?.paused ? '显示双语' : '只看原文';
  $('#info').textContent = status?.message || '按需翻译，跳过表单、编辑区和代码。';
}
for (const el of document.querySelectorAll('button')) {
  el.title = el.dataset.tip;
  el.onclick = async () => {
    el.blur();
    if (['local','follow','cloud'].includes(el.id)) return select(el.id);
    try {
      if (el.id === 'go' || el.id === 'tools') await chrome.storage.local.set({mode});
      await send(el.id);
      window.close();
    } catch { $('#info').textContent = '页面已变化，请刷新后再试。'; }
  };
}
init().catch(() => { $('#info').textContent = '请在普通网页中打开，浏览器内部页面和扩展商店不支持翻译。'; });
