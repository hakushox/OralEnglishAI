// 仅在用户打开工具时注入。所有阅读状态限定在当前文档中。
(() => {
  if (globalThis.speakNaturalReader) return;
  globalThis.speakNaturalReader = true;
  const excluded = 'nav,aside,footer,form,button,textarea,input,select,pre,code,table,svg,canvas,script,style,noscript,[role="navigation"],[role="menu"],[role="textbox"],[aria-hidden="true"],[hidden],[translate="no"],.notranslate';
  const blocks = 'h1,h2,h3,h4,p,li,blockquote,figcaption,dd,dt,div';
  const mine = new WeakSet();
  let session;
  function element() {
    const node = document.createElement('span');
    mine.add(node);
    node.style.cssText = 'all:initial!important;display:block!important;min-width:0!important;';
    return node;
  }
  function original(node) {
    // 译文只写入隔离的影子树，原有链接、强调和点击事件均保留。
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    let text = '', part;
    while ((part = walker.nextNode())) {
      const parent = part.parentElement;
      if (parent.closest(excluded) || parent.isContentEditable ||
          !parent.checkVisibility({opacityProperty:true,visibilityProperty:true})) continue;
      text += part.nodeValue;
    }
    return text.replace(/\s+/g,' ').trim();
  }
  function eligible(node) {
    if (!node.checkVisibility({opacityProperty:true,visibilityProperty:true}) || node.isContentEditable || node.closest(excluded) || node.querySelector(blocks+',form,textarea,button,pre,table,figure,video,[contenteditable]')) return false;
    if (node.matches('div') && (!node.closest('main,article,[role=main]') || node.textContent.length < 75)) return false;
    const style = getComputedStyle(node);
    if (!['block','list-item','flow-root'].includes(style.display) || style.visibility !== 'visible' ||
        style.whiteSpace === 'nowrap' || style.webkitLineClamp !== 'none' ||
        ['hidden','clip'].includes(style.overflowY) || node.clientWidth < 110) return false;
    return true;
  }
  function draw(node, text, result) {
    const host = element();
    const style = getComputedStyle(node);
    const label = document.createElement('span');
    label.lang = 'zh-CN';
    label.style.cssText = 'display:block;margin:.46em 0 .6em;line-height:1.65;font-family:system-ui,sans-serif;font-weight:400;text-align:start;direction:ltr;overflow-wrap:anywhere;border-inline-start:2px solid #cf913e;padding-inline-start:.72em;opacity:.86;';
    label.style.color = style.color;
    label.style.fontSize = Math.max(14,Math.min(24,parseFloat(style.fontSize)*.94))+'px';
    label.textContent = result.value;
    label.title = result.source;
    host.attachShadow({mode:'closed'}).append(label);
    node.append(host);
    session.rendered.set(node,{text,host});
  }
  function report(s) {
    const count = s.rendered.size;
    s.message = s.error || (s.paused ? '原文模式' : s.busy ? '正在翻译…' : count ? '已译 '+count+' 段' : '附近暂无英文正文');
    s.label.textContent = s.message;
    s.label.title = s.source || '';
    s.switcher.textContent = s.error ? '重试' : s.paused ? '双语' : '原文';
  }
  function controls(s) {
    const panel = s.panel = element();
    panel.style.cssText += 'position:fixed!important;bottom:18px!important;right:18px!important;z-index:2147483646!important;';
    const root = panel.attachShadow({mode:'closed'});
    const box = document.createElement('div');
    box.style.cssText = 'display:flex;align-items:center;gap:7px;padding:6px 9px 6px 13px;background:#181b19;color:#fff5da;border:1px solid #ffffff30;border-radius:22px;box-shadow:0 3px 16px #0003;font:13px/1.45 system-ui;max-width:min(330px,82vw);';
    s.label = document.createElement('span');
    s.label.setAttribute('role','status');
    box.append(s.label);
    function button(title, label, action) {
      const b = document.createElement('button');
      b.title = b.dataset.tip = title;
      b.textContent = label;
      b.style.cssText = 'font:inherit;white-space:nowrap;cursor:pointer;border:0;color:#efc474;background:#34332d;padding:4px 9px;border-radius:14px';
      b.onclick = e => { b.blur(); if (e.isTrusted) action(); };
      box.append(b);
      return b;
    }
    s.switcher = button('切换原文和双语，出错时可重试','原文',()=>toggle(s));
    button('结束翻译并移除译文','×',end);
    root.append(box);
    document.body.append(panel);
    report(s);
  }
  function disconnect(s) {
    s.port?.disconnect();
    s.port = null;
    s.busy = false;
  }
  function end() {
    const s = session;
    if (!s) return;
    session = null;
    disconnect(s);
    clearTimeout(s.timer);
    s.observer.disconnect();
    s.events.abort();
    for (const {host} of s.rendered.values()) host.remove();
    s.panel.remove();
    s.cache.clear();
  }
  function toggle(s, resume = false) {
    if (location.href !== s.url) return end();
    s.paused = !(resume || s.error || s.paused);
    s.error = '';
    if (s.paused) disconnect(s);
    for (const {host} of s.rendered.values()) host.style.setProperty('display',s.paused?'none':'block','important');
    report(s);
    schedule();
  }
  function schedule() {
    const s = session;
    if (!s || s.timer || s.paused || s.busy || s.error || document.hidden) return;
    s.timer = setTimeout(() => {
      s.timer = null;
      if (session === s && !s.paused && !document.hidden) scan(s);
    },120);
  }
  function scan(s) {
    if (location.href !== s.url) return end();
    for (const [node,entry] of s.rendered) {
      if (!node.isConnected || entry.host.parentNode !== node || original(node) !== entry.text) {
        entry.host.remove();
        s.rendered.delete(node);
      }
    }
    const texts = [];
    const main = document.querySelector('main,[role=main]');
    const articles = document.querySelectorAll('article');
    const areas = main ? [main] : articles.length ? articles : [document.body];
    const candidates = [];
    for (const area of areas) for (const node of area.querySelectorAll(blocks)) {
      if (s.rendered.has(node)) continue;
      const r = node.getBoundingClientRect();
      if (!r.width || !r.height || r.bottom < -100 || r.top > innerHeight*1.6 ||
          r.left >= innerWidth || r.right <= 0 || !eligible(node)) continue;
      const text = original(node);
      if (text.length > 4500 || !/[A-Za-z]{2,}/.test(text) ||
          (text.match(/[A-Za-z]/g)||[]).length < Math.max(4,text.length*.35)) continue;
      candidates.push({node,text,off:r.top >= innerHeight || r.bottom <= 0});
    }
    let size = 0;
    for (const {node,text} of candidates.sort((a,b)=>a.off-b.off)) {
      if (s.cache.has(text)) draw(node,text,s.cache.get(text));
      else if (texts.length < 4 && !texts.includes(text) && size+text.length <= 4500) {
        texts.push(text);
        size += text.length;
      }
    }
    if (!texts.length) return report(s);
    s.busy = true;
    report(s);
    if (!s.port) {
      const port = s.port = chrome.runtime.connect({name:'reader'});
      port.onDisconnect.addListener(() => {
        void chrome.runtime.lastError;
        if (s.port !== port) return;
        s.port = null;
        if (s.busy) {
          s.busy = false;
          s.error = '翻译连接已断开';
          report(s);
        }
      });
      port.onMessage.addListener(r => {
        if (session !== s || s.port !== port) return;
        s.busy = false;
        if (r.error || r.translations?.length !== s.pending.length) {
          s.error = r.error || '译文不完整';
          report(s);
          return;
        }
        s.source = r.source;
        s.pending.forEach((t,i) => s.cache.set(t,{value:r.translations[i],source:r.source}));
        schedule();
      });
    }
    s.pending = texts;
    s.port.postMessage({texts,mode:s.mode});
  }
  function start(mode) {
    if (session?.mode === mode && session.url === location.href) return toggle(session,true);
    end();
    const s = session = {mode,url:location.href,rendered:new Map(),cache:new Map(),events:new AbortController()};
    controls(s);
    const opt = {passive:true,signal:s.events.signal};
    for (const type of ['scroll','resize','visibilitychange']) window.addEventListener(type,schedule,{...opt,capture:true});
    window.addEventListener('pagehide',end,opt);
    s.observer = new MutationObserver(records => {
      if (location.href !== s.url) return end();
      if (records.some(r=>r.type === 'characterData' || [...r.addedNodes,...r.removedNodes].some(n=>!mine.has(n)))) schedule();
    });
    s.observer.observe(document.body,{childList:true,subtree:true,characterData:true});
    schedule();
  }
  chrome.runtime.onMessage.addListener(({action,mode},sender,reply) => {
    if (sender.id !== chrome.runtime.id || sender.tab) return;
    if (action === 'go') start(mode);
    if (action === 'stop') end();
    if (action === 'toggle' && session) toggle(session);
    const s = session;
    reply(s ? {mode:s.mode,paused:s.paused,error:s.error,message:[s.message,s.source].filter(Boolean).join(' · ')} : null);
  });
})();
