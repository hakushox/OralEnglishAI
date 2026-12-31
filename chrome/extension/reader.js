// 仅在用户打开工具时注入。所有阅读状态限定在当前文档中。
(() => {
  if (globalThis.speakNaturalReader) return;
  globalThis.speakNaturalReader = true;
  const excluded = 'form,textarea,input,select,pre,code,svg,canvas,script,style,noscript,[role="textbox"],[contenteditable]:not([contenteditable=false]),[aria-hidden=true],[hidden],[translate=no],.notranslate';
  const bodyOnly = 'nav,aside,footer,button,table,[role=navigation],[role=menu]';
  const blocks = 'h1,h2,h3,h4,h5,h6,p,li,blockquote,figcaption,dd,dt,div,summary,th,td,caption,a,button,span,small,time,label';
  const paragraph = 'p,h1,h2,h3,h4,h5,h6,blockquote,figcaption,dd,dt,summary,button,a,th,td,caption';
  const mine = new WeakSet();
  let session;
  // 目录锚点不改变文章，散列路由切换则停止处理，避免跨页发送。
  function samePage(s) {
    if (s.url === location.href) return true;
    const u = new URL(s.url);
    if (u.origin !== location.origin || u.pathname !== location.pathname || u.search !== location.search) return false;
    try {
      const anchor = hash => !hash || document.getElementById(decodeURIComponent(hash.slice(1)));
      return !!(anchor(location.hash) && anchor(u.hash));
    } catch { return false; }
  }
  function element() {
    const node = document.createElement('span');
    mine.add(node);
    node.style.cssText = 'all:initial!important;display:block!important;min-width:0!important;';
    return node;
  }
  function original(node) {
    const walker = document.createTreeWalker(node,NodeFilter.SHOW_TEXT);
    let text = '', part;
    while ((part = walker.nextNode())) {
      const parent = part.parentElement;
      if (parent.closest(excluded) || parent.isContentEditable ||
          !parent.checkVisibility({opacityProperty:true,visibilityProperty:true})) continue;
      text += part.nodeValue;
    }
    return text.replace(/\s+/g,' ').trim();
  }
  // 先确定整句的归属。含行内链接的短句只翻译一次，导航中的独立链接仍逐个处理。
  const nested = 'div,p,li,h1,h2,h3,h4,h5,h6,table,form,textarea,pre,video,[contenteditable],ul,ol,section,article,nav,header,footer';
  function sentenceBox(node) {
    return node && !node.querySelector(nested) &&
      [...node.childNodes].some(n => n.nodeType === 3 && /[a-z]/i.test(n.data));
  }
  function linkGroup(node) {
    return node.matches('p,li,div,small,span') && node.closest('nav,footer,[role=navigation]') &&
      node.querySelectorAll('a').length > 1;
  }
  function candidate(s,node) {
    if (mine.has(node) || !node.matches(blocks) || node.closest(excluded)) return false;
    if (node.matches('div,li') && node.querySelector(nested)) return false;
    if (s.scope === 'article' && (node.closest(bodyOnly) || (s.hasMain && !node.closest('main,article,[role=main]')))) return false;
    const parent = node.parentElement;
    const owner = parent?.closest(paragraph);
    if (owner && !owner.querySelector(nested) && !linkGroup(owner)) return false;
    if (linkGroup(node)) return false;
    if (node.matches('div,li')) {
      return sentenceBox(node) || !node.querySelector('a,button,span,small,time,label');
    }
    if (node.matches('a,button,span,small,time,label')) {
      const box = parent?.closest('div,li');
      if (sentenceBox(box) && !linkGroup(box)) return false;
      if (node.matches('span,small,time,label')) {
        const wrapper = parent?.closest('span,small,time,label');
        if ((wrapper && !wrapper.querySelector('a,button')) || node.querySelector('a,button')) return false;
      }
    }
    return !node.querySelector(nested);
  }
  function track(s,root) {
    if (root.nodeType !== 1 || mine.has(root) || !root.isConnected || root.closest(excluded)) return;
    if (candidate(s,root)) s.viewport.observe(root);
    for (const node of root.querySelectorAll(blocks)) if (candidate(s,node)) s.viewport.observe(node);
  }
  function remove(s,node) {
    const item = s.rendered.get(node);
    if (item) {
      item.host.cleanup?.();
      item.host.remove();
      s.rendered.delete(node);
    }
    s.fragments.delete(node);
    s.visible.delete(node);
    s.viewport.unobserve(node);
  }
  function watch(s) {
    s.visible = new Set();
    s.fragments = new WeakMap();
    s.hasMain = !!document.querySelector('main,article,[role=main]');
    s.viewport = new IntersectionObserver(entries => {
      if (session !== s) return;
      for (const e of entries) {
        if (e.isIntersecting && e.target.isConnected) s.visible.add(e.target);
        else s.visible.delete(e.target);
      }
      schedule();
    },{rootMargin:'120px 0px 420px'});
    track(s,document.body);
    s.observer = new MutationObserver(records => {
      if (!samePage(s)) return end();
      const dirty = new Set();
      for (const r of records) {
        if (r.type === 'attributes') {
          if (mine.has(r.target)) continue;
          if (r.target.closest(excluded)) {
            remove(s,r.target);
            for (const n of r.target.querySelectorAll(blocks)) remove(s,n);
          } else track(s,r.target);
        }
        if (r.type === 'childList') {
          if ([...r.addedNodes,...r.removedNodes].every(n=>mine.has(n))) continue;
          for (const root of r.removedNodes) {
            if (root.nodeType !== 1 || mine.has(root)) continue;
            remove(s,root);
            for (const n of root.querySelectorAll(blocks)) remove(s,n);
          }
          for (const root of r.addedNodes) track(s,root);
        }
        const el = r.target.nodeType === 1 ? r.target : r.target.parentElement;
        if (el) {
          const box = el.closest('div,li');
          dirty.add(el.closest(paragraph) || el.closest(blocks));
          if (box && (s.rendered.has(box) || sentenceBox(box))) dirty.add(box);
        }
      }
      for (const node of dirty) {
        if (!node) continue;
        remove(s,node);
        if (node.isConnected && candidate(s,node)) s.viewport.observe(node);
      }
      if (dirty.size) schedule();
    });
    s.observer.observe(document.body,{childList:true,subtree:true,characterData:true,
      attributeFilter:['hidden','aria-hidden','translate','contenteditable']});
  }
  function draw(node, result) {
    const host = element();
    const style = getComputedStyle(node);
    const label = document.createElement('span');
    label.lang = 'zh-CN';
    label.style.cssText = 'display:block;margin:.46em 0 .6em;line-height:1.65;font-family:system-ui,sans-serif;font-weight:400;text-align:start;direction:ltr;overflow-wrap:anywhere;border-inline-start:2px solid #cf913e;padding-inline-start:.72em;opacity:.86;';
    label.style.color = style.color;
    label.style.fontSize = Math.max(14,Math.min(24,parseFloat(style.fontSize)*.94))+'px';
    const compact = node.matches('a,button,th,td,small,time,span,label,summary') ||
        node.closest('nav,footer,aside,[role=navigation]') || style.whiteSpace === 'nowrap';
    if (compact) {
      label.style.cssText = 'font:normal 0.85em/1.4 system-ui;opacity:.84;white-space:normal;overflow-wrap:anywhere;';
      label.style.color = style.color;
      label.style.fontSize = Math.max(11,parseFloat(style.fontSize)*.82)+'px';
      host.style.setProperty('display','inline','important');
      host.style.setProperty('pointer-events','none','important');
      host.setAttribute('aria-hidden','true');
    }
    label.textContent = (compact ? ' · ' : '') + result.value;
    label.title = result.source;
    host.attachShadow({mode:'closed'}).append(label);
    node.append(host);
    // 有固定高度或宽度的控件不强行撑开，改在悬停时显示译文。
    if (compact && node.clientWidth && (node.scrollWidth > node.clientWidth + 2 ||
        node.scrollHeight > node.clientHeight + 2)) {
      host.style.setProperty('position','absolute','important');
      label.style.cssText = 'display:none;position:fixed;z-index:2147483645;background:#191c1a;color:#fff8e8;padding:6px 10px;border-radius:7px;max-width:75vw;white-space:normal;font:14px/1.45 system-ui';
      label.textContent = result.value;
      const cleanup = new AbortController();
      host.cleanup = () => cleanup.abort();
      const opt = {signal:cleanup.signal};
      node.addEventListener('pointerenter', () => {
        const r = node.getBoundingClientRect();
        label.style.display = 'block';
        label.style.left = Math.max(0,Math.min(innerWidth-label.offsetWidth, r.left))+'px';
        label.style.top = (r.bottom + label.offsetHeight < innerHeight ? r.bottom : Math.max(0,r.top-label.offsetHeight))+'px';
      },opt);
      node.addEventListener('pointerleave',()=>{label.style.display='none';},opt);
    }
    session.rendered.set(node,{host,display:compact?'inline':'block'});
  }
  function report(s) {
    s.message = s.error || (s.paused ? '原文模式' : s.busy ? '正在翻译…' : s.rendered.size ? (s.cloudBlocked && s.mode === 'follow' ? '未授权 · 已用本地' : '双语阅读') : '附近暂无英文内容');
    s.label.textContent = s.message;
    s.label.title = s.source || '';
    if (s.error) s.reveal();
    s.switcher.textContent = s.error ? '重试' : s.paused ? '双语' : '原文';
  }
  function controls(s) {
    const panel = s.panel = element();
    panel.style.cssText += 'position:fixed!important;top:75vh!important;right:3px!important;z-index:2147483646!important;';
    const root = panel.attachShadow({mode:'closed'});
    const box = document.createElement('div');
    box.style.cssText = 'display:flex;align-items:center;gap:7px;padding:6px;background:#181b19;color:#fff5da;border:1px solid #ffffff30;border-radius:22px;box-shadow:0 3px 16px #0003;font:13px/1.45 system-ui;max-width:min(330px,82vw);';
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
    let dock = {right:true, ratio:.75}, drag, moved = false, timer;
    const style = document.createElement('style');
    style.textContent = `
      .folded:not(:hover):not(:focus-within) > :not(:first-child) {display:none}
      .folded:not(:hover):not(:focus-within) {opacity:.86}
      button:hover {filter:brightness(1.35)}
    `;
    root.append(style);
    function place() {
      const side = dock.right ? 'right' : 'left';
      panel.style.setProperty(dock.right ? 'left':'right','auto','important');
      panel.style.setProperty(side,'3px','important');
      panel.style.setProperty('top',Math.max(0,Math.min(innerHeight - box.offsetHeight,
        innerHeight*dock.ratio - box.offsetHeight/2))+'px','important');
      box.style.flexDirection = dock.right ? 'row-reverse':'row';
    }
    function foldLater() {
      clearTimeout(timer);
      timer = setTimeout(()=>{
        if (!drag && !s.error && !box.matches(':hover,:focus-within')) {
          box.classList.add('folded');
          place();
        }
      },1800);
    }
    s.reveal = () => {
      box.classList.remove('folded');
      if (!drag) place();
      foldLater();
    };
    const grip = button('拖动猫头鹰调整位置，松开后贴边','',s.reveal);
    grip.style.cssText = 'border:none;padding:0;background:none;cursor:grab;touch-action:none;display:flex;';
    grip.setAttribute('aria-label','展开阅读工具');
    const icon = document.createElement('img');
    icon.width = icon.height = 29;
    icon.draggable = false;
    icon.style.borderRadius = '50%';
    grip.append(icon);
    box.prepend(grip);
    // 内嵌项目猫头鹰，避免给网页授予扩展资源访问权。
    icon.src = 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="74 638 556 556">
  <path fill="#de421c" d="M174 778 242 786Q303 710 388 704Q396 675 416 643L443 708C510 740 540 822 501 894C575 1004 557 1178 436 1178H287C169 1178 134 1012 216 927Q193 884 208 841Q189 817 174 778Z"/>
  <path fill="#a41a15" d="M216 927C310 997 235 1070 218 1147C156 1094 157 997 216 927ZM517 921C431 979 475 1056 510 1144C565 1088 555 984 517 921Z"/>
  <path fill="#ffd29d" d="M361 802C364 739 431 699 477 746C518 788 515 855 464 888Q427 910 413 934C374 903 325 971 266 942C221 920 209 852 239 815C268 780 319 777 361 802Z"/>
  <g fill="#fff6e3">
    <ellipse cx="313" cy="866" rx="58" ry="55"/>
    <ellipse cx="431" cy="802" rx="54" ry="53"/>
  </g>
  <g fill="#211f25">
    <circle cx="342" cy="849" r="25.5"/>
    <circle cx="455" cy="783" r="25"/>
  </g>
  <path fill="#551333" d="M392 857 417 877 414 915 387 888Z"/>
</svg>`);
    grip.onpointerdown = e => {
      if (!e.isTrusted || e.button !== 0) return;
      moved = false;
      drag = {x:e.clientX,y:e.clientY};
      grip.setPointerCapture(e.pointerId);
    };
    grip.onpointermove = e => {
      if (!drag || Math.hypot(e.clientX-drag.x,e.clientY-drag.y)<4) return;
      moved = true;
      box.classList.add('folded');
      panel.style.setProperty('right','auto','important');
      panel.style.setProperty('left',Math.max(0,Math.min(innerWidth-box.offsetWidth,
        e.clientX - grip.offsetLeft - 14))+'px','important');
      panel.style.setProperty('top',Math.max(0,Math.min(innerHeight-box.offsetHeight,e.clientY-20))+'px','important');
    };
    grip.onpointerup = grip.onpointercancel = e => {
      if (!drag) return;
      drag = null;
      if (moved) {
        dock = {right:e.clientX>innerWidth/2,ratio:Math.max(0,Math.min(1,e.clientY/innerHeight))};
        chrome.storage.local.set({dock});
      }
      place();
      foldLater();
    };
    box.onpointerenter = s.reveal;
    box.onpointerleave = foldLater;
    window.addEventListener('resize',place,{signal:s.events.signal});
    s.cleanup = () => clearTimeout(timer);
    chrome.storage.local.get('dock').then(data=>{
      if (!drag && !moved && data.dock && session===s) { dock=data.dock; place(); }
    });
    s.switcher = button('切换原文和双语，出错时可重试','原文',()=>toggle(s));
    button('结束翻译并移除译文','×',end);
    root.append(box);
    document.body.append(panel);
    place();
    foldLater();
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
    s.viewport.disconnect();
    s.events.abort();
    for (const {host} of s.rendered.values()) { host.cleanup?.(); host.remove(); }
    s.cleanup();
    s.panel.remove();
    s.cache.clear();
  }
  function toggle(s, resume = false) {
    if (!samePage(s)) return end();
    s.paused = !(resume || s.error || s.paused);
    s.error = '';
    // 暂停时不再提交新批次，保留本页授权和已发出的响应。
    for (const {host,display} of s.rendered.values()) host.style.setProperty('display',s.paused?'none':display,'important');
    report(s);
    schedule();
  }
  function schedule() {
    const s = session;
    if (!s || s.timer || s.paused || s.busy || s.error || document.hidden) return;
    s.timer = setTimeout(() => {
      s.timer = null;
      if (session === s && !s.paused && !document.hidden) scan(s);
    },35);
  }
  // 以句末或词间空格为界切分超长段。多批返回后合并为同一段译文。
  function splitText(text) {
    const parts = [];
    while (text.length > 4500) {
      const head = text.slice(0,4000);
      let cut = Math.max(head.lastIndexOf('. '),head.lastIndexOf('? '),head.lastIndexOf('! '));
      if (cut < 2000) cut = head.lastIndexOf(' ');
      if (cut < 2000) cut = 3999;
      if (/[\uD800-\uDBFF]/.test(text[cut])) cut--;
      parts.push(text.slice(0,cut+1).trim());
      text = text.slice(cut+1).trim();
    }
    if (text) parts.push(text);
    return parts;
  }
  function scan(s) {
    if (!samePage(s)) return end();
    const texts = [], candidates = [];
    for (const node of s.visible) {
      if (!node.isConnected || s.rendered.has(node) || !candidate(s,node) ||
          !node.checkVisibility({opacityProperty:true,visibilityProperty:true})) continue;
      const r = node.getBoundingClientRect();
      if (!r.width || !r.height || r.top > innerHeight+420 || r.bottom < -120) continue;
      const text = original(node);
      if (!/[A-Za-z]{2,}/.test(text) ||
          (text.match(/[A-Za-z]/g)||[]).length < Math.max(2,text.length*.28)) continue;
      const off = r.top >= innerHeight || r.bottom <= 0;
      candidates.push({node,text,priority: (off ? 4 : 0) + (node.closest('nav,header,footer,aside') ? 2 : 0) + (text.length < 32 ? 1 : 0)});
    }
    let size = 0;
    const ready = [];
    for (const {node,text} of candidates.sort((a,b)=>a.priority-b.priority)) {
      let entry = s.fragments.get(node);
      if (!entry || entry.text !== text) {
        entry = {text,parts:splitText(text),results:[]};
        if (entry.parts.length > 1) s.fragments.set(node,entry);
      }
      const {parts,results:cached} = entry;
      // 超长段落的已完成分片独立保留到合并，避免因全页缓存淘汰而重复请求。
      parts.forEach((part,i)=>{ cached[i] ??= s.cache.get(part); });
      if (cached.every(Boolean)) {
        s.fragments.delete(node);
        ready.push({node,result:{value:cached.map(c=>c.value).join(' '),source:cached[0].source}});
        continue;
      }
      for (const [i,part] of parts.entries()) {
        if (texts.length >= 4) break;
        if (cached[i] || texts.includes(part) || size+part.length > 4500) continue;
        texts.push(part);
        size += part.length;
      }
    }
    for (const {node,result} of ready) draw(node,result);
    if (!texts.length) return report(s);
    s.busy = true;
    report(s);
    if (!s.port) {
      const port = s.port = chrome.runtime.connect({name:'reader'});
      port.onDisconnect.addListener(() => {
        void chrome.runtime.lastError;
        if (session !== s || s.port !== port) return;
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
        if (r.cloudBlocked) s.cloudBlocked = true;
        if (r.error || r.translations?.length !== s.pending.length) {
          s.error = r.error || '译文不完整';
          report(s);
          return;
        }
        s.source = r.source;
        s.pending.forEach((t,i) => s.cache.set(t,{value:r.translations[i],source:r.source}));
        while (s.cache.size > 500) s.cache.delete(s.cache.keys().next().value);
        schedule();
      });
    }
    s.pending = texts;
    s.port.postMessage({texts,mode:s.mode,cloudBlocked:!!s.cloudBlocked});
  }
  function start(mode,scope) {
    if (session?.mode === mode && samePage(session)) {
      if (session.scope !== scope) {
        // 切换阅读范围保留授权、已发送请求和结果缓存。
        const s = session;
        s.viewport.disconnect();
        s.observer.disconnect();
        for (const node of s.rendered.keys()) remove(s,node);
        s.scope = scope;
        watch(s);
      }
      return toggle(session,true);
    }
    const cloudBlocked = session?.cloudBlocked;
    end();
    const s = session = {mode,scope,cloudBlocked,url:location.href,rendered:new Map(),cache:new Map(),events:new AbortController()};
    controls(s);
    const opt = {passive:true,signal:s.events.signal};
    for (const type of ['resize','visibilitychange']) window.addEventListener(type,schedule,{...opt,capture:true});
    window.addEventListener('pagehide',end,opt);
    watch(s);
    schedule();
  }
  chrome.runtime.onMessage.addListener(({action,mode,scope},sender,reply) => {
    if (sender.id !== chrome.runtime.id || sender.tab) return;
    if (action === 'go') start(mode,scope);
    if (action === 'stop') end();
    if (action === 'toggle' && session) toggle(session);
    const s = session;
    reply(s ? {mode:s.mode,scope:s.scope,paused:s.paused,error:s.error,message:[s.message,s.source].filter(Boolean).join(' · ')} : null);
  });
})();
