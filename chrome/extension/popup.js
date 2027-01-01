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
  const active=status&&!status.paused;
  $('#go').textContent=active?'结束翻译':'全文翻译';
  $('#go').title=active?'移除译文，保留浮窗和划词':'翻译网页，滚动时继续处理新内容';

}
async function send(action) {
  const effective = mode === 'follow' && !policy?.cloud ? 'local' : mode;
  return chrome.tabs.sendMessage(tab.id, {action,mode:effective}, {frameId:0});
}
const origins=['https://*/*','http://*/*'];
const autoId='reading-owl';
async function autoSetup(){
  const control=$('#auto');
  if(!chrome.permissions)return;
  const registered=async()=> (await chrome.scripting.getRegisteredContentScripts({ids:[autoId]})).length>0;
  control.checked=await chrome.permissions.contains({origins})&&await registered();
  control.disabled=false;
  control.onchange=async()=>{
    control.disabled=true;
    try{
      if(control.checked){
        if(!await chrome.permissions.request({origins})){
          control.checked=false;
          $('#info').textContent='未授权自动显示，仍可手动打开。';
          return;
        }
        if(!await registered())await chrome.scripting.registerContentScripts([{
          id:autoId,matches:origins,js:['owl.js','memo.js','reader.js','auto.js'],runAt:'document_idle',persistAcrossSessions:true
        }]);
        await chrome.scripting.executeScript({target:{tabId:tab.id},func:()=>globalThis.showReadingOwl()});
        status=await send('status');
        $('#tools').hidden=!!status;
        $('footer').hidden=!status;
      }else{
        if(await registered())await chrome.scripting.unregisterContentScripts({ids:[autoId]});
        await chrome.permissions.remove({origins});
      }
    }catch{
      control.checked=await registered().catch(()=>false);
      $('#info').textContent='请检查网站访问权限后重试。';
    }finally{control.disabled=false;}
  };
}
async function init() {
  $('[id=go]').disabled = true;
  [tab] = await chrome.tabs.query({active:true,currentWindow:true});
  if (!/^https?:/.test(tab.url || '')) throw Error();
  await chrome.scripting.executeScript({target:{tabId:tab.id},files:['owl.js','memo.js','reader.js']});
  status = await send('status');
  const key = 'navigation:' + new URL(tab.url).origin;
  const hideKey='hide:'+new URL(tab.url).origin;
  const prefs = await chrome.storage.local.get(['mode',key,hideKey]);
  $('#restore').hidden=!prefs[hideKey];
  $('#restore').onclick=async()=>{
    await chrome.storage.local.remove(hideKey);
    if(!status)await chrome.scripting.executeScript({target:{tabId:tab.id},func:()=>globalThis.showReadingOwl()});
    window.close();
  };
  autoSetup().catch(()=>{$('#auto').disabled=true;});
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

  $('#info').textContent = status?.message || '按需翻译，跳过表单、编辑区和代码。';
}
for (const el of document.querySelectorAll('button')) {
  el.title = el.dataset.tip;
  el.onclick = async () => {
    el.blur();
    if (['local','follow','cloud'].includes(el.id)) return select(el.id);
    try {
      if (el.id === 'go' || el.id === 'tools') await chrome.storage.local.set({mode});
      await send(el.id==='go'&&status&&!status.paused?'toggle':el.id);
      window.close();
    } catch { $('#info').textContent = '页面已变化，请刷新后再试。'; }
  };
}
init().catch(() => { $('#info').textContent = '请在普通网页中打开，浏览器内部页面和扩展商店不支持翻译。'; });
