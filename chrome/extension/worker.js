// 仅接受本扩展在普通网页顶层创建的连接。页面不能指定进程、网址或模型接口。
const host = 'com.speaknatural.reader';
// 只缓存用户勾选站点的短导航译文。索引不包含原句、页面路径或查询参数。
const week = 7 * 86400000;
async function cacheKey(mode, text) {
  const bytes = new TextEncoder().encode(mode + '\n' + text);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), n=>n.toString(16).padStart(2,'0')).join('');
}
let writes = Promise.resolve();
function update(task) {
  writes = writes.then(task).catch(()=>{});
  return writes;
}
// 收录状态和笔记走独立的短连接，避免等待网页翻译或每次划词都启动 Python。
let notesPort, notesIdle;
const waiting=[];
function noteRequest(data,reply) {
  clearTimeout(notesIdle);
  if(!notesPort) {
    const port=notesPort=chrome.runtime.connectNative(host);
    port.onMessage.addListener(response=>{
      waiting.shift()?.(response);
      if(!waiting.length) notesIdle=setTimeout(()=>{
        port.disconnect();
        if(notesPort===port) notesPort=null;
      },20000);
    });
    port.onDisconnect.addListener(()=>{
      void chrome.runtime.lastError;
      if(port!==notesPort) return;
      notesPort=null;
      waiting.splice(0).forEach(done=>done({error:'笔记组件未连接'}));
    });
  }
  waiting.push(reply);
  notesPort.postMessage(data);
}
chrome.runtime.onMessage.addListener((m,s,reply)=>{
  if (m.note && s.id===chrome.runtime.id && s.tab && s.frameId===0 && /^https?:/.test(s.url) &&
      ['reminder','saved','save','enrich','append','recent','open','desktop','speech'].includes(m.note.type)) {
    const data={...m.note,url:s.url.split(/[?#]/)[0]};
    if(data.type==='reminder'){
      // 串行领取每日提示，多个标签同时打开也只出现一次。
      update(async()=>{
        const today=new Date().toDateString();
        if((await chrome.storage.local.get('reminded')).reminded===today)return false;
        await chrome.storage.local.set({reminded:today});
        return true;
      }).then(show=>reply({show:!!show}));
    }else if(data.type==='speech'){
      // 与笔记读取分开，长音频分帧传输。
      const port=chrome.runtime.connectNative(host);
      let audio='',done=false;
      const finish=result=>{
        if(done)return;
        done=true;
        clearTimeout(timer);
        reply(result);
        port.disconnect();
      };
      const timer=setTimeout(()=>finish({}),27000);
      port.onDisconnect.addListener(()=>{void chrome.runtime.lastError;finish({});});
      port.onMessage.addListener(r=>{
        if(r.chunk){audio+=r.chunk;return;}
        finish({...r,audio:audio+(r.audio||'')});
      });
      port.postMessage({type:data.sentence===false?'pronounce':'speech',text:data.text,mode:data.mode});
    }else if (data.type==='open'||data.type==='desktop') {
      chrome.runtime.sendNativeMessage(host,{type:data.type}).then(async r=>{
        if (Number.isInteger(r.port) && r.port>0 && r.port<65536)
          await chrome.tabs.create({url:'http://127.0.0.1:'+r.port+(data.type==='open'?'/#learning':'/')});
        reply(r);
      }).catch(()=>reply({error:'未能打开学习中心'}));
    } else noteRequest(data,reply);
    return true;
  }
  if (s.url !== chrome.runtime.getURL('popup.html') || !/^navigation:https?:/.test(m.cacheSite)) return;
  const key = m.cacheSite;
  update(()=>m.enable ? chrome.storage.local.set({[key]:{}}) : chrome.storage.local.remove(key)).then(()=>reply(true));
  return true;
});
async function readCache(key, request) {
  const entries = (await chrome.storage.local.get(key))[key];
  if (!entries) return {};
  const matches = {};
  const keys = [];
  for (const i of request.navigation || []) {
    const text = request.texts[i];
    if (!text || text.length > 80) continue;
    const id = await cacheKey(request.mode, text);
    keys.push([i,id]);
    const item = entries[id];
    if (item && item.time > Date.now()-week) matches[i] = item.value;
  }
  return {matches,keys};
}
function remember(key, keys, translations) {
  update(async()=>{
    const entries = (await chrome.storage.local.get(key))[key];
    if (!entries) return;
    for (const [i,id] of keys) {
      const value = translations[i];
      if (value && value.length <= 160 && !(entries[id]?.time > Date.now()-week)) entries[id] = {value,time:Date.now()};
    }
    const recent = Object.entries(entries).filter(([,v])=>v.time>Date.now()-week).slice(-200);
    await chrome.storage.local.set({[key]:Object.fromEntries(recent)});
  });
}
// 共用排队顺序，授权连接仍按页隔离。智能可能回退本地，和本地共用一个名额。
const queue=[], running=new Set();
// 分别保留最近一个普通连接和两个已授权连接，不在页面间转交凭据。
const idlePools=[new Set(),new Set()];
function pump(){
  while(running.size<2){
    const localBusy=[...running].some(job=>job.local);
    const ready=job=>!job.hidden && !(job.local && localBusy);
    const job=queue.find(j=>j.lookup && ready(j)) || queue.find(ready);
    if(!job)return;
    queue.splice(queue.indexOf(job),1);
    running.add(job);
    job.started=job.run().catch(job.fail);
  }
}
chrome.runtime.onConnect.addListener(client => {
  const s = client.sender;
  if (s.id !== chrome.runtime.id || !s.tab || s.frameId !== 0 ||
      !/^https?:/.test(s.url) || client.name !== 'reader') {
    client.disconnect();
    return;
  }
  const key = 'navigation:' + new URL(s.url).origin;
  let channel,timer,current,hidden=false,hold=false;
  function unpark(){
    clearTimeout(timer);
    for(const pool of idlePools)pool.delete(close);
  }
  function close(){
    unpark();
    const port=channel;
    channel=null;
    hold=false;
    port?.disconnect();
  }
  function idle(){
    unpark();
    if(!channel)return;
    const pool=idlePools[Number(hold)];
    pool.add(close);
    if(pool.size>(hold?2:1))pool.values().next().value();
    if(!hold)timer=setTimeout(close,hidden?1500:10000);
  }
  function finish(job,result){
    if(current!==job)return;
    current=null;
    running.delete(job);
    const i=queue.indexOf(job);
    if(i>=0)queue.splice(i,1);
    idle();
    if(result)try{client.postMessage(result);}catch{close();}
    pump();
  }
  client.onDisconnect.addListener(()=>{
    close();
    if(current)finish(current);
  });
  client.onMessage.addListener(request=>{
    if(request.cancelPage){
      if(current && !current.sent && !current.lookup)finish(current,{cancelled:true});
      return;
    }
    if(typeof request.hidden==='boolean'){
      hidden=request.hidden;
      if(current)current.hidden=hidden;
      else idle();
      pump();
      return;
    }
    if(current || !['local','follow','cloud'].includes(request.mode) || !Array.isArray(request.texts))return;
    const job=current={hidden,local:request.mode!=='cloud',lookup:!!request.lookup};
    job.fail=()=>{
      if(current!==job)return;
      close();
      finish(job,{error:'翻译组件未连接，请检查本机注册和 Chrome 文件访问权限'});
    };
    job.run=async()=>{
      // 到出队时再查本站缓存，以便使用上一页刚存好的译文。
      if(request.navigation?.length)await writes;
      const cache=request.navigation?.length ? await readCache(key,request).catch(()=>({})) : {};
      if(current!==job)return;
      if(job.hidden){
        running.delete(job);
        queue.push(job);
        pump();
        return;
      }
      const matches=cache.matches||{};
      const texts=request.texts.filter((_,i)=>!matches[i]);
      const hits=request.texts.length-texts.length;
      if(!texts.length)return finish(job,{translations:request.texts.map((_,i)=>matches[i]),hits,source:'本站缓存'});
      unpark();
      if(!channel){
        const port=channel=chrome.runtime.connectNative(host);
        port.onDisconnect.addListener(()=>{
          void chrome.runtime.lastError;
          if(channel!==port)return;
          unpark();
          channel=null;
          if(current?.sent)current.fail();
        });
        port.onMessage.addListener(response=>{
          if(channel===port)current?.reply?.(response);
        });
      }
      job.reply=response=>{
        if(response.translations && hits+response.translations.length===request.texts.length){
          let j=0;
          response.translations=request.texts.map((_,i)=>matches[i]||response.translations[j++]);
          response.hits=hits;
          if(cache.keys?.length)remember(key,cache.keys,response.translations);
        }
        hold=!!response.holdSession;
        finish(job,response);
      };
      job.sent=true;
      timer=setTimeout(()=>{
        close();
        finish(job,{error:'翻译超时，请检查模型或网络后重试'});
      },100000);
      channel.postMessage({texts,lookup:job.lookup,context:request.context,mode:request.mode,cloudBlocked:request.cloudBlocked});
    };
    queue.push(job);
    pump();
    return job.started;
  });
});
