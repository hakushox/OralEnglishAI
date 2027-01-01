// 仅在用户打开工具时注入。所有阅读状态限定在当前文档中。
(() => {
  if (globalThis.speakNaturalReader) return;
  globalThis.speakNaturalReader = true;
  const excluded = 'form,textarea,input,select,pre,code,svg,canvas,script,style,noscript,[role="textbox"],[contenteditable]:not([contenteditable=false]),[aria-hidden=true],[hidden],[translate=no],.notranslate';
  const menus = 'nav,header,[role=navigation],[role=menu],[role=menubar],[role=tablist],[role=tabpanel],[popover]';
  const blocks = 'h1,h2,h3,h4,h5,h6,p,li,blockquote,figcaption,dd,dt,div,summary,th,td,caption,a,button,span,small,time,label';
  const paragraph = 'p,h1,h2,h3,h4,h5,h6,blockquote,figcaption,dd,dt,summary,button,a,th,td,caption';
  const mine = new WeakSet();
  let session;
  // 扩展重载后，旧页面仍可能保留事件监听器。只清理当前会话并提示一次。
  function alive(s,error){
    if(session!==s)return false;
    try{
      if(chrome.runtime?.id && !/extension context invalidated/i.test(error?.message||''))return true;
    }catch{}
    end();
    const tip=element();
    tip.style.cssText+='position:fixed!important;right:12px!important;bottom:18px!important;z-index:2147483647!important;background:#191d1b!important;color:#ffda92!important;padding:12px!important;border-radius:14px!important;font:14px system-ui!important';
    tip.textContent='扩展已更新，请刷新此页后重新打开扩展。';
    document.body?.append(tip);
    setTimeout(()=>tip.remove(),6000);
    return false;
  }
  async function storage(s,method,arg){
    try{return await chrome.storage.local[method](arg);}
    catch(error){alive(s,error);return {};}
  }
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
    node.style.cssText = 'all:initial!important;visibility:inherit!important;color:inherit!important;display:block!important;min-width:0!important;';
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
    if (node.closest(menus)) {
      const link = node.closest('a,button,[role=menuitem],[role=tab]');
      if (link?.matches(blocks) && !link.querySelector('ul,ol,nav,[role=menu],a,button')) return node === link;
    }
    if (node.matches('div,li') && node.querySelector(nested)) return false;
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
  // 隐藏或关闭翻译时停止监听。返回时只清掉已过期的译文，复用其余缓存。
  function syncWatch(s) {
    if(document.hidden || s.paused){
      clearTimeout(s.menuTimer);
      s.viewport?.disconnect();
      s.observer?.disconnect();
      s.observer=null;
      s.visible?.clear();
      return;
    }
    if(s.observer)return;
    if(!samePage(s))return end();
    for(const [node,item] of s.rendered){
      if(!node.isConnected || !item.host.isConnected || !candidate(s,node) ||
         original(node)!==item.text || !node.checkVisibility({visibilityProperty:true}))remove(s,node);
    }
    watch(s);
  }
  function watch(s) {
    s.visible = new Set();
    s.fragments ??= new WeakMap();
    s.viewport = new IntersectionObserver(entries => {
      if (session !== s || !s.observer) return;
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
          if (['class','style','aria-expanded','open'].includes(r.attributeName)) {
            if (r.target.closest(menus) || r.target.matches('details,[aria-expanded]')) menuChanged(s);
            continue;
          }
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
      attributeFilter:['hidden','aria-hidden','translate','contenteditable','class','style','aria-expanded','open']});
  }
  // 悬停和焦点切换可能只改变 CSS，元素的交叉区域保持不变。
  function menuChanged(s) {
    clearTimeout(s.menuTimer);
    s.menuTimer = setTimeout(()=>{
      if (session !== s || !samePage(s) || s.paused || document.hidden) return;
      for (const [node,item] of s.rendered) {
        if (node.isConnected && !node.closest(menus + ',details,[aria-expanded]') && !node.matches('a,button')) continue;
        if (!node.isConnected || !node.checkVisibility({visibilityProperty:true,opacityProperty:true}) ||
            (node.closest(menus) && original(node) !== item.text)) {
          remove(s,node);
          if (node.isConnected && candidate(s,node)) s.viewport.observe(node);
        }
      }
      schedule();
    },175);
  }
  function draw(node, result, text) {
    const host = element();
    const style = getComputedStyle(node);
    const label = document.createElement('span');
    label.lang = 'zh-CN';
    label.style.cssText = 'display:block;margin:.46em 0 .6em;line-height:1.65;font-family:system-ui,sans-serif;font-weight:400;text-align:start;direction:ltr;overflow-wrap:anywhere;border-inline-start:2px solid #cf913e;padding-inline-start:.72em;opacity:.86;';
    label.style.color = 'inherit';
    label.style.fontSize = Math.max(14,Math.min(24,parseFloat(style.fontSize)*.94))+'px';
    const compact = node.matches('a,button,th,td,small,time,span,label,summary') ||
        node.closest('nav,footer,aside,[role=navigation]') || style.whiteSpace === 'nowrap';
    if (compact) {
      label.style.cssText = 'font:normal 0.85em/1.4 system-ui;opacity:.84;white-space:normal;overflow-wrap:anywhere;';
      label.style.color = 'inherit';
      label.style.fontSize = Math.max(11,parseFloat(style.fontSize)*.82)+'px';
      host.style.setProperty('display','inline','important');
      host.style.setProperty('pointer-events','none','important');
      host.setAttribute('aria-hidden','true');
    }
    label.textContent = (compact ? ' · ' : '') + result.value;
    label.title = result.source;
    host.attachShadow({mode:'closed'}).append(label);
    const nav = compact && node.closest(menus);
    const height = nav && node.getBoundingClientRect().height;
    const navHeight = nav && nav.getBoundingClientRect().height;
    node.append(host);
    // 有固定高度或宽度的控件不强行撑开，改在悬停时显示译文。
    if ((nav && (node.getBoundingClientRect().height > height + 2 || nav.getBoundingClientRect().height > navHeight + 2)) || (compact && node.clientWidth && (node.scrollWidth > node.clientWidth + 2 ||
        node.scrollHeight > node.clientHeight + 2))) {
      host.style.setProperty('position','absolute','important');
      label.style.cssText = 'display:none;position:fixed;z-index:2147483645;background:#191c1a;color:#fff8e8;padding:6px 10px;border-radius:7px;max-width:75vw;white-space:normal;font:14px/1.45 system-ui';
      label.textContent = result.value;
      const cleanup = new AbortController();
      host.cleanup = () => cleanup.abort();
      const opt = {signal:cleanup.signal};
      const show = () => {
        const r = node.getBoundingClientRect();
        label.style.display = 'block';
        label.style.left = Math.max(0,Math.min(innerWidth-label.offsetWidth, r.left))+'px';
        label.style.top = (r.bottom + label.offsetHeight < innerHeight ? r.bottom : Math.max(0,r.top-label.offsetHeight))+'px';
      };
      const hide = ()=>{ label.style.display='none'; };
      node.addEventListener('pointerenter',show,opt);
      node.addEventListener('focus',show,opt);
      node.addEventListener('pointerleave',hide,opt);
      node.addEventListener('blur',hide,opt);
      if (node.matches(':hover,:focus')) show();
    }
    session.rendered.set(node,{host,text,label,result,display:compact?'inline':'block'});
  }
  function report(s) {
    const action=s.paused?'全文翻译':'结束翻译';
    s.message=s.error || (s.busy?'翻译中':s.paused?'':'全文翻译中');
    s.label.hidden=s.paused&&!s.error;
    s.label.textContent=s.error||(!s.paused?'全文翻译中':'');
    s.refreshOwl();
    s.grip.dataset.tip=s.grip.title=action+' · 拖动可贴边';
    s.grip.setAttribute('aria-label',action);
    s.grip.setAttribute('aria-pressed',String(!s.paused));
    s.pickButton.setAttribute('aria-pressed',String(!!s.pick));
    s.place();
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
      b.onclick = e => { b.blur(); if (e.isTrusted&&alive(s)) action(); };
      box.append(b);
      return b;
    }
    let dock = {right:true, ratio:.75}, drag, moved = false, timer;
    const style = document.createElement('style');
    style.textContent = `
      .folded:not(:hover):not(:focus-within) > :not(:first-child) {display:none!important}
      .folded:not(:hover):not(:focus-within) {opacity:.86}
      button:hover {filter:brightness(1.35)}
      button:not(:first-child)[aria-pressed=true],.rail>div button[aria-pressed=true]{outline:1px solid #efc474;background:#604922!important}
      button:disabled{cursor:default!important;opacity:.7}
      .writing,.excerpts{max-height:46vh!important}
      .excerpts summary b::after{content:'  ›';font:14px system-ui;color:#a6a69e}
      .excerpts details[open] summary b::after{content:'  ⌄'}
      .rail{max-height:92vh;overflow:auto;scrollbar-width:none}
      .rail span{width:72px;overflow-wrap:anywhere;font-size:11px;text-align:center}
      .rail button:not(:first-child){width:100%}
      .rail.folded:not(:hover):not(:focus-within){border-radius:50%!important}

    `;
    box.className='rail folded';
    root.append(style);
    function place() {
      const side = dock.right ? 'right' : 'left';
      panel.style.setProperty(dock.right ? 'left':'right','auto','important');
      panel.style.setProperty(side,'3px','important');
      box.style.flexDirection = dock.ratio>.5 ? 'column-reverse':'column';
      const anchor=innerHeight*dock.ratio;
      const top=Math.max(0,Math.min(innerHeight-box.offsetHeight,
        dock.ratio>.5 ? anchor-box.offsetHeight+24 : anchor-24));
      panel.style.setProperty('top',top+'px','important');
      if(s.preview){
        s.preview.style[dock.right?'left':'right']='auto';
        s.preview.style[dock.right?'right':'left']='calc(100% + 10px)';
          tail.style[dock.right?'left':'right']='auto';
          tail.style[dock.right?'right':'left']='calc(100% - 5px)';
          tail.style[dock.ratio>.5?'top':'bottom']='auto';
          tail.style[dock.ratio>.5?'bottom':'top']='16px';
          tail.style.transform=dock.right?'none':'scaleX(-1)';
        s.preview.style.width='min(300px,calc(100vw - '+(box.offsetWidth+44)+'px))';
        s.preview.style[dock.ratio>.5?'top':'bottom']='auto';
        s.preview.style[dock.ratio>.5?'bottom':'top']='0';
      }
    }
    s.place=()=>{ if (!drag) place(); };
    function foldLater() {
      clearTimeout(timer);
      timer = setTimeout(()=>{
        if (!drag && !box.matches(':hover,:focus-within')) {
          box.classList.add('folded');
          place();
        }
      },340);
    }
    s.reveal = () => {
      box.classList.remove('folded');
      if (!drag) place();
      foldLater();
    };
    const grip=s.grip=button('全文翻译','',()=>{
      if(!moved) toggle(s);
      moved=false;
    });
    grip.style.cssText = 'border:none;padding:0;background:none;cursor:grab;touch-action:none;display:flex;';
    grip.onkeydown=()=>{moved=false;};
    const icon = document.createElement('canvas');
    grip.append(icon);
    box.prepend(grip);
    globalThis.mountReadingOwl(icon,grip,s);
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
        storage(s,'set',{dock});
      }
      place();
      foldLater();
    };
    box.onpointerenter = s.reveal;
    box.onfocusin = s.reveal;
    box.onfocusout = foldLater;
    box.onpointerleave = foldLater;
    window.addEventListener('resize',place,{signal:s.events.signal});
    s.cleanup = () => clearTimeout(timer);
    storage(s,'get','dock').then(data=>{
      if (!drag && !moved && data.dock && session===s) { dock=data.dock; place(); }
    });
    const preview = s.preview = document.createElement('div');
    preview.style.cssText = 'position:absolute;width:min(300px,78vw);background:#191d1b;color:#faf5e9;padding:12px 15px;border:1px solid #ffffff30;border-radius:14px;box-shadow:0 6px 22px #0003;font:15px/1.6 system-ui;overflow:auto;overflow-wrap:anywhere;max-height:38vh';
    preview.hidden = true;
    const tail=document.createElement('i');
    tail.style.cssText='position:absolute;width:18px;height:16px;background:#191d1b;clip-path:polygon(0 0,100% 48%,0 100%);pointer-events:none';
    tail.hidden=true;
    root.append(preview,tail);
    const opt={signal:s.events.signal,passive:true};

    let dismissTimer,autoTimer,hoverTimer,hoverTarget,hoverText,pointed;
    const sheet=new CSSStyleSheet();
    sheet.replaceSync('::highlight(sn-context){background:rgba(235,177,55,.24)}::highlight(sn-term){background:#ffcf69;color:#251900}');
    document.adoptedStyleSheets=[...document.adoptedStyleSheets,sheet];
    const clearMark=()=>{
      CSS.highlights?.delete('sn-context');
      CSS.highlights?.delete('sn-term');
    };
    s.events.signal.addEventListener('abort',()=>{
      clearTimeout(hoverTimer);
      document.adoptedStyleSheets=document.adoptedStyleSheets.filter(x=>x!==sheet);
    },{once:true});
    s.dismiss=()=>{
      clearTimeout(dismissTimer);
      clearTimeout(autoTimer);
      clearMark();
      if(s.queued?.keep)s.backlog.push(s.queued);
      s.selection=s.queued=null;
      preview.hidden=tail.hidden=true;
      preview.classList.remove('excerpts');
      if(preview.classList.contains('writing')){
        preview.classList.remove('writing');
        preview.replaceChildren();
      }
    };
    function showCard(){
      preview.replaceChildren();
      preview.scrollTop=0;
      preview.hidden=false;
      place();
    }
    const hideLater=()=>{
      clearTimeout(dismissTimer);
      const waiting=s.selection && (s.selection===s.queued||s.selection===s.activeSelection||s.selection===s.activeSelection?.follower);
      dismissTimer=setTimeout(()=>{if (!preview.matches(':hover,:focus-within')) s.dismiss();},waiting?15000:3000);
    };
    preview.onpointerenter=()=>clearTimeout(dismissTimer);
    preview.onpointerleave=()=>{if(s.selection) hideLater();};
    preview.onfocusout=preview.onpointerleave;
    preview.style.whiteSpace='pre-line';
    const send=async note=>{
      if(!alive(s))return null;
      try{return await chrome.runtime.sendMessage({note});}catch(error){alive(s,error);return null;}
    };
    s.pickButton=button('开关划词，右侧箭头设置取词方式','划词',()=>{
      clearTimeout(hoverTimer);
      s.dismiss();
      s.pick=!s.pick;
      report(s);
      place();
    });
    function options(){
      s.dismiss();showCard();
      preview.append('划词方式 · '+(s.pick?'已开启':'已关闭')+'\n');
      for(const [name,value] of [['选中划词',false],['指向划词',true]]){
        const b=action(name,value?'鼠标停留 400 毫秒后取词':'拖选文字，或按住 Shift 指向取词',()=>{
          clearTimeout(hoverTimer);
          s.pick=true;s.hover=value;
          report(s);s.dismiss();
        });
        if(!!s.hover!==value){b.style.color='#eee';b.style.background='#393b35';}
      }
      preview.append('\n按住 Shift + 鼠标指向取词');
    }
    const arrow=button('选择选中划词或指向划词','⌄',options);
    const pair=document.createElement('div');
    pair.style.cssText='display:flex;gap:2px';
    pair.append(s.pickButton,arrow);
    box.append(pair);
    arrow.style.padding='3px 6px';
    function action(label,tip,fn){
      const b=document.createElement('button');
      b.textContent=label;
      b.dataset.tip=b.title=tip;
      b.style.cssText='cursor:pointer;background:#f4cc80;border:0;border-radius:16px;padding:6px 11px;margin:9px 5px 0 0;color:#211a10;font:600 13px system-ui';
      b.onclick=e=>{b.blur();if(e.isTrusted&&alive(s)) fn(b);};
      preview.append(b);
      return b;
    }
    function classify(text) {
      if (/^(?:would you|could you|point being|how about|what if)\b/i.test(text)) return '表达';
      if (/\bas .+ as\b|\bthe more\b|\bif .*would\b/i.test(text)) return '句型';
      if (/[.!?]$/.test(text) || text.split(/\s+/).length>8) return '语料';
      return /\s/.test(text) ? '短语' : '单词';
    }
    // 将原文文本节点映射回 Range。仅绘制高亮，不改写网页内容和链接。
    function context(range,raw) {
      const first=range.startContainer;
      const parent=first.nodeType===3?first.parentElement:first;
      const block=parent.closest('p,li,blockquote,h1,h2,h3,h4,td,button,[role=button],div,article')||parent;
      const basic={raw,text:raw,sentence:raw,term:range};
      if(first.nodeType!==3 || !block.contains(range.endContainer)) return basic;
      const walk=document.createTreeWalker(block,NodeFilter.SHOW_TEXT);
      let n,source='',pos=-1;
      const nodes=[];
      while((n=walk.nextNode())){
        const el=n.parentElement;
        if(el.closest(excluded)||el.isContentEditable||!el.checkVisibility({visibilityProperty:true,opacityProperty:true})) continue;
        if(n===first) pos=source.length+range.startOffset;
        nodes.push([source.length,n]);
        source+=n.data;
        if(source.length>24000) return basic;
      }
      if(pos<0) return basic;
      while(pos<source.length && /\s/.test(source[pos])) pos++;
      const point=i=>{
        const [start,node]=nodes.findLast(([start])=>start<=i);
        return [node,i-start];
      };
      function span(a,b){
        const r=new Range();
        r.setStart(...point(a));r.setEnd(...point(b));
        return r;
      }
      const part=new Intl.Segmenter('en',{granularity:'sentence'}).segment(source).containing(pos);
      if(!part) return basic;
      const sentence=part.segment.trim().replace(/\s+/g,' ');
      if(!sentence.includes(raw)||sentence.length>12000) return basic;
      const result={...basic,sentence,whole:span(part.index,part.index+part.segment.length)};
      if(/^[a-z]+$/i.test(raw)&&source.startsWith(raw,pos)){
        const start=pos-(source.slice(0,pos).match(/[a-z'-]+$/i)?.[0].length||0);
        const end=pos+raw.length+(source.slice(pos+raw.length).match(/^[a-z'-]+/i)?.[0].length||0);
        result.text=source.slice(start,end);
        result.term=span(start,end);
        result.suggestion=source.slice(start).match(/^[a-z]+(?: (?:me|him|her|you|it|them|us))? (?:in to|out of|up|down|onto|on|off|in|out|back|over|away)\b/i)?.[0];
        if(result.suggestion) result.phrase=span(start,start+result.suggestion.length);
      }
      return result;
    }
    function mark(info) {
      if(!CSS.highlights) return;
      if(info.whole) CSS.highlights.set('sn-context',new Highlight(info.whole));
      CSS.highlights.set('sn-term',new Highlight(info.term));
    }
    async function openApp(b,type='open'){
      b.disabled=true;
      const r=await send({type});
      b.disabled=false;
      if(!r?.ok) b.textContent='打开失败，请重试';
    }
    // 快速翻译只能用于首行预览，详情按原句单独缓存。
    function detailed(value){
      return value.split('\n').filter(x=>x.trim()).length>=3;
    }
    function choose(info,hover=false){
      s.dismiss();
      const {raw,text,sentence,suggestion}=info;
      mark(info);
      tail.hidden=false;
      showCard();
      const title=document.createElement('strong'), line=document.createElement('div');
      title.textContent=text;
      title.style.color='#ffda92';
      const key=JSON.stringify([text,sentence]);
      const entry=s.selection={text,sentence,key,line,meaning:s.lookups.get(key)||s.cache.get(text)?.value||''};
      preview.append(title,line);
      title.style.cssText='font:700 20px system-ui;color:#ffda92';
      line.style.cssText='font:14px/1.6 system-ui;margin:4px 0 6px;white-space:pre-line';
      if(suggestion&&text===raw){
        const phrase=document.createElement('div');
        phrase.style.cssText='display:flex;gap:12px;align-items:center;border-block:1px solid #ffffff20;padding:8px 0;color:#bcbfb4;font:12px system-ui';
        phrase.textContent='原文搭配';
        const link=action(suggestion,'查看完整搭配',()=>choose({...info,raw:suggestion,text:suggestion,term:info.phrase,suggestion:null}));
        link.style.cssText='border:none;background:none;padding:0;color:#ffdb91;font:600 15px system-ui;cursor:pointer;text-decoration:underline;text-underline-offset:3px';
        phrase.append(link);
        preview.append(phrase);
      }
      hideLater();
      const valid=()=>entry===s.selection && session===s && samePage(s);
      const extra=document.createElement('div');
      extra.style.cssText='font:13px/1.65 system-ui;white-space:pre-line;color:#ede5d6;margin-bottom:6px';
      preview.append(extra);
      const data={text,sentence,kind:info.fragment?'片段':classify(text),page:document.title.slice(0,300)};
      function display(){
        const [brief,...rest]=entry.meaning.split('\n');
        line.textContent=(entry.expanded?brief:brief.slice(0,160))||entry.problem||'正在查询…';
        extra.hidden=!entry.expanded;
        extra.textContent=entry.expanded?rest.join('\n'):'';
        if(entry.expanded && !detailed(entry.meaning)) extra.textContent+='\n'+(entry.problem||'正在整理搭配和例句…');
        if(valid()&&(!entry.expanded||entry.problem||detailed(entry.meaning)))hideLater();
      }
      entry.display=display;
      entry.persist=()=>{
        if(!entry.stored||!detailed(entry.meaning)||entry.persisted)return;
        entry.persisted=true;
        send({type:'enrich',text,sentence,meaning:entry.meaning}).then(r=>{
          if(!r?.ok)entry.persisted=false;
        });
      };
      function lookup(){
        display();
        if(detailed(entry.meaning)||(!entry.expanded&&entry.meaning))return;
        entry.problem='';
        if(s.activeSelection===entry || s.queued===entry) return;
        // 重新划到同一原句时复用尚未返回的查询。
        if(s.activeSelection?.key===entry.key){
          s.activeSelection.follower=entry;
          hideLater();
          return;
        }
        if(!entry.meaning)line.textContent='正在查询…';
        s.queued=entry;
        hideLater();
        schedule();
      }
      display();
      const status=send({type:'saved',text,sentence});
      const save=action('Save','保存英文原句及来源到学习中心',async b=>{
        b.disabled=true;
        entry.expanded=true;
        more.textContent='收起';
        entry.keep=true;
        lookup();
        const r=await send({...data,type:'save',meaning:entry.meaning});
        if(r?.ok){entry.stored=true;entry.persist();}
        if(!valid()) return;
        if(!r?.ok){b.disabled=false;b.textContent='重试保存';return;}
        entry.saved=true;
        b.textContent='✓ Saved';
        if(!r.added){display();return;}
        const head=document.createElement('small');
        head.style.color='#b8d9bf';
        head.textContent='今日 '+r.today+' 条 · 本页今日 '+r.pageCount+' 条\n';
        preview.prepend(head);
        entry.expanded=true;
        entry.meaning ||= r.usage?.replace(/[#*_]/g,'').slice(0,120)||'';
        display();
        const detail=document.createElement('div');
        const pos=sentence.indexOf(text);
        if(sentence!==text&&pos>=0){
          const bold=document.createElement('strong');
          bold.style.color='#ffda92';
          bold.textContent=text;
          detail.append(sentence.slice(0,pos),bold,sentence.slice(pos+text.length));
          line.after(detail);
        }
        if(!matchMedia('(prefers-reduced-motion: reduce)').matches)
          icon.animate([{transform:'translateY(0)'},{transform:'translateY(-4px)'},{transform:'translateY(0)'}],{duration:390});
        if(r.today>=10 && valid() && (await send({type:'reminder'}))?.show && valid()){
          const reminder=document.createElement('div');
          reminder.style.cssText='font:14px/1.5 system-ui;color:#ffda92;margin-bottom:6px';
          reminder.textContent='今天记了 '+r.today+' 条啦，去学习中心练一轮吧！';
          preview.prepend(reminder);
        }
        if(valid()) hideLater();
      });
      const append=async()=>{
        const r=await status;
        if(!valid()||!r?.saved||r.known||entry.appending||sentence===text||document.hidden||
            !info.term.startContainer.isConnected) return;
        entry.appending=true;
        const result=await send({...data,type:'append',meaning:entry.meaning});
        if(result?.ok){entry.stored=true;entry.persist();}
        if(valid() && result?.added) save.textContent='✓ 已补充例句';
        if(valid() && !result?.ok) { save.disabled=false;save.textContent='重试保存'; }
      };
      status.then(r=>{
        if(!valid()||entry.saved) return;
        if(r?.saved){
          save.textContent='✓ Saved';save.disabled=true;
          entry.stored=!!r.known;
          if(!hover && r.reviewDue && !document.hidden){
            send({type:'reminder'}).then(result=>{
              if(!result?.show || !valid() || document.hidden)return;
              const hint=document.createElement('div');
              hint.style.cssText='font:12px/1.5 system-ui;color:#ffda92;margin-top:6px';
              hint.textContent='上次没答对，今天可以再练一次。';
              preview.append(hint);
              action('去复习','打开学习中心复习网页笔记',openApp);
            });
          }
          if(r.meaning && (!entry.meaning||detailed(r.meaning))){entry.meaning=r.meaning;display();}
        }
        if(!entry.meaning) lookup();
      });
      if(!hover && !info.fragment) autoTimer=setTimeout(append,1100);
      const more=action('更多解释','查看搭配、例句和使用场景，缺少时使用当前引擎查询',async b=>{
        clearTimeout(dismissTimer);
        entry.expanded=!entry.expanded;
        b.textContent=entry.expanded?'收起':'更多解释';
        await status;
        if(!valid())return;
        if(entry.expanded){append();lookup();}else display();
        hideLater();
      });
      if(text.length<300) speaker(text,false,/[.!?]$/.test(text)||classify(text)==='语料');
      if(text!==raw) action('保留原选区','撤销自动补全',()=>choose({...info,text:raw,term:info.rawRange,fragment:true,suggestion:null}));
    }
    const pick=e=>{
      if(preview.classList.contains('writing')||!s.pick||s.hover||!e.isTrusted||!samePage(s)||e.target===panel) return;
      if(e.type==='keyup'&&!e.key.startsWith('Arrow'))return;
      clearTimeout(hoverTimer);
      s.dismiss();
      const sel=getSelection();
      if(!sel?.rangeCount||sel.isCollapsed)return;
      const range=sel.getRangeAt(0).cloneRange();
      const parent=range.commonAncestorContainer.nodeType===1?range.commonAncestorContainer:range.commonAncestorContainer.parentElement;
      if(!parent||parent.closest(excluded)||mine.has(parent)||
          [...parent.querySelectorAll(excluded)].some(n=>!mine.has(n)&&range.intersectsNode(n)))return;
      const raw=sel.toString().trim().replace(/\s+/g,' ');
      if(!/[a-z]/i.test(raw)||raw.length>4500)return;
      choose({...context(range,raw),rawRange:range});
    };
    function inspect(target,x,y){
      if(preview.classList.contains('writing')||!alive(s)||!target?.isConnected||target===panel||target.closest(excluded)||!samePage(s))return;
      // 按文本位置命中，按钮禁止选中时用实际单词矩形兜底，不提交整个控件。
      const link=target.closest('a,button,[role=button],[role=link]');
      const hit=(node,offset)=>{
        if(!node||node.nodeType!==3||node.parentElement.closest(excluded))return;
        const words=new Intl.Segmenter('en',{granularity:'word'}).segment(node.data);
        const r=new Range();
        for(const part of offset==null ? words : [words.containing(offset),words.containing(Math.max(0,offset-1))]){
          if(!part?.isWordLike||!/[a-z]/i.test(part.segment))continue;
          r.setStart(node,part.index);r.setEnd(node,part.index+part.segment.length);
          if([...r.getClientRects()].some(rect=>x>=rect.left&&x<=rect.right&&y>=rect.top&&y<=rect.bottom))
            return {...context(r,part.segment),rawRange:r};
        }
      };
      const caret=document.caretRangeFromPoint(x,y);
      let info=caret&&target.contains(caret.startContainer)&&hit(caret.startContainer,caret.startOffset);
      if(!info&&link){
        const walker=document.createTreeWalker(link,NodeFilter.SHOW_TEXT);
        let node;
        while(!info&&(node=walker.nextNode())) info=hit(node);
      }
      if(!info)return;
      if(hoverTarget===target&&hoverText===info.text&&s.selection?.text===info.text)return;
      hoverTarget=target;hoverText=info.text;
      choose(info,true);
    }
    function aim(e){
      if(!e.isTrusted)return;
      clearTimeout(hoverTimer);
      pointed=[e.target,e.clientX,e.clientY];
      if(e.buttons||e.target===panel||!(s.pick&&(s.hover||e.shiftKey)))return;
      hoverTimer=setTimeout(()=>inspect(...pointed),400);
    }
    document.addEventListener('pointermove',aim,opt);
    document.addEventListener('keydown',e=>{
      if(e.isTrusted&&e.key==='Shift'&&!e.repeat&&s.pick&&pointed){
        clearTimeout(hoverTimer);
        hoverTimer=setTimeout(()=>inspect(...pointed),400);
      }
      if(e.key==='Escape'){clearTimeout(hoverTimer);s.dismiss();}
    },opt);
    document.addEventListener('keyup',e=>{if(e.key==='Shift')clearTimeout(hoverTimer);},opt);
    window.addEventListener('blur',()=>{clearTimeout(hoverTimer);clearTimeout(autoTimer);},opt);
    document.addEventListener('pointerdown',e=>{
      clearTimeout(hoverTimer);
      if(e.target!==panel){
        clearTimeout(autoTimer);
        if(preview.classList.contains('excerpts'))s.dismiss();
      }
    },{...opt,capture:true});
    document.addEventListener('scroll',()=>{clearTimeout(hoverTimer);pointed=null;},{...opt,capture:true});
    for(const type of ['pointerup','keyup']) document.addEventListener(type,pick,opt);
    let audioContext,playing;
    s.events.signal.addEventListener('abort',()=>audioContext?.close().catch(()=>{}),{once:true});
    function speaker(text,compact=true,sentence=false){
      const cloud=s.mode!=='local'&&!s.cloudBlocked&&text.length<=1200;
      const tip=sentence&&text.length<=200?'优先用已启用的 Groq，其次用 Edge TTS，失败时使用设备语音':'用 Edge TTS 联网朗读，失败时使用设备语音';
      const b=action('朗读',cloud?tip:'用设备英语语音朗读',async btn=>{
        if(playing){
          const old=playing;
          playing=null;
          old.stop?.();
          old.btn.textContent='朗读';
          if(old.btn===btn)return;
        }
        const job=playing={btn};
        const finish=label=>{
          if(playing!==job)return;
          playing=null;
          btn.textContent=label;
        };
        if(cloud&&!s.cloudBlocked){
          btn.textContent='合成中';
          try{
            audioContext??=new AudioContext();
            await audioContext.resume();
            const r=await send({type:'speech',text,mode:s.mode,sentence});
            if(r?.cloudBlocked)s.cloudBlocked=true;
            if(playing!==job||!btn.isConnected)return finish('朗读');
            if(r?.audio){
              const source=audioContext.createBufferSource();
              source.buffer=await audioContext.decodeAudioData(Uint8Array.from(atob(r.audio),c=>c.charCodeAt(0)).buffer);
              if(playing!==job||!btn.isConnected)return finish('朗读');
              source.connect(audioContext.destination);
              source.onended=()=>finish('朗读');
              job.stop=()=>source.stop();
              btn.textContent='停止';
              btn.title=btn.dataset.tip=(r.source||'Groq · Orpheus')+(r.cached?' · 本机缓存':'');
              source.start();
              return;
            }
          }catch{}
        }
        if(playing!==job||!btn.isConnected)return finish('朗读');
        btn.title=btn.dataset.tip='设备英语语音';
        const synth=window.speechSynthesis;
        try{
          if(!synth)throw Error();
          const local=()=>synth.getVoices().find(v=>v.localService&&/^en(?:[-_]|$)/i.test(v.lang));
          if(!local())await new Promise(resolve=>setTimeout(resolve,350));
          if(playing!==job||!btn.isConnected)return finish('朗读');
          const voice=local();
          if(!voice)return finish('暂无英语语音');
          const speech=new SpeechSynthesisUtterance(text);
          speech.voice=voice;
          speech.lang=voice.lang;
          speech.onerror=()=>finish('重试朗读');
          speech.onend=()=>finish('朗读');
          job.stop=()=>synth.cancel();
          btn.textContent='朗读中';
          synth.speak(speech);
        }catch(error){if(alive(s,error))finish('朗读失败');}
      });
      if(compact)b.style.cssText='float:right;font:12px system-ui;border:0;border-radius:12px;background:#343932;color:#ffe1a3;padding:4px 9px;cursor:pointer';
      return b;
    }
    function part(parent,tag,text,css){
      const el=document.createElement(tag);
      el.textContent=text;
      el.style.cssText=css;
      parent.append(el);
      return el;
    }
    function renderExcerpt(summary,gloss,row){
      summary.replaceChildren();
      gloss.replaceChildren();
      const [brief,...lines]=(row.meaning||'').split('\n');
      part(summary,'b',row.title,'color:#ffda92;font:650 18px/1.4 system-ui');
      part(summary,'div',brief,'color:#faf5e9;font:14px/1.55 system-ui;margin-top:3px');
      const caption='font:600 11px/1.6 system-ui;color:#98cdb9;letter-spacing:1px;margin:10px 0 2px';
      for(const line of lines){
        const match=line.match(/^(搭配|例句|用法)\s*[·：:]\s*(.+)$/);
        if(!match){part(gloss,'div',line,'');continue;}
        const [,name,body]=match;
        const label=part(gloss,'div',name,caption);
        const split=body.search(/[\u3400-\u9fff]/);
        if(name!=='用法'&&split!==0){
          const en=(split<0?body:body.slice(0,split)).replace(/[（(—–\s]+$/,'');
          if(name==='例句'&&en)label.append(speaker(en,true,true));
          part(gloss,'div',en,'color:#fff6de');
          if(split>0)part(gloss,'div',body.slice(split).replace(/[）)]$/,''),'color:#b7bfb9;font-size:13px');
        }else part(gloss,'div',body,'color:#d3d9d3');
      }
      if(row.sentence&&row.sentence!==row.title){
        const label=part(gloss,'div','原文',caption+';border-top:1px solid #ffffff20;padding-top:8px');
        label.append(speaker(row.sentence,true,true));
        part(gloss,'div',row.sentence,'color:#b7bfb9;font-size:13px');
      }
    }
    async function notes(filter='page'){
      s.dismiss();showCard();
      preview.classList.add('excerpts');
      window.speechSynthesis?.getVoices();
      const heading=document.createElement('strong');
      preview.append(heading,document.createElement('br'));
      const close=action('×','关闭单词本',s.dismiss);
      close.setAttribute('aria-label','关闭单词本');
      close.style.cssText+=';float:right;margin:0;padding:3px 9px;background:#ffffff16;color:inherit;font-size:18px';
      preview.prepend(close);
      heading.textContent='读取本机笔记…';
      for(const [key,name] of [['page','本页'],['today','今日'],['recent','最近']]){
        const b=action(name,'查看'+name+'收录的最近 30 个语境',()=>notes(key));
        if(key!==filter){b.style.background='#343731';b.style.color='#fff5da';}
      }
      const r=await send({type:'recent',filter});
      if(!heading.isConnected||preview.hidden)return;
      if(!r?.ok){heading.textContent='未连接单词本，请检查本机组件';return;}
      heading.textContent='单词本 · 今日 '+r.today+' 条 · 共 '+r.total+' 项';
      if(!r.items.length){
        preview.append(filter==='page'?'\n暂无收录。可查看「今日」或「最近」。':'\n暂无收录');
      }
      for(const row of r.items){
        const item=document.createElement('details'),summary=document.createElement('summary');
        item.style.cssText='padding:9px 0;border-bottom:1px solid #ffffff28;cursor:pointer';
        const read=speaker(row.title,true,['句型','语料'].includes(row.kind)||/[.!?]$/.test(row.title));
        summary.style.cssText='list-style:none;cursor:pointer;padding-right:60px';
        const date=document.createElement('small');
        date.style.cssText='font:10px system-ui;color:#a1a499;display:block;margin-top:6px';
        try{
          const url=new URL(row.site||(filter==='page'?location.origin+location.pathname:''));
          if(['http:','https:'].includes(url.protocol)){
            const link=part(date,'a',url.hostname+' ↗','color:#a1a499;text-decoration:none');
            link.href=url.href;link.target='_blank';link.rel='noopener noreferrer';link.title=row.page||url.hostname;
          }
        }catch{}
        date.append((date.childNodes.length?'  ·  ':'')+row.day);
        const gloss=document.createElement('div');
        gloss.style.cssText='font:14px/1.65 system-ui;white-space:pre-line;margin:7px 0';
        renderExcerpt(summary,gloss,row);
        item.append(summary,gloss,date);
        if(!detailed(row.meaning)){
          const fill=action('补充解释','为这条原句生成搭配、例句和用法',b=>{
            b.disabled=true;
            const key=JSON.stringify([row.title,row.sentence]);
            const task={key,text:row.title,sentence:row.sentence,keep:true,line:gloss,
              persist:async()=>{
                const r=await send({type:'enrich',text:row.title,sentence:row.sentence,meaning:task.meaning});
                row.meaning=task.meaning;
                renderExcerpt(summary,gloss,row);
                if(r?.ok)b.remove();
                else{b.disabled=false;b.textContent='重试保存';}
              },
              display:()=>{}};
            task.failed=msg=>{gloss.textContent=msg;b.disabled=false;};
            if(s.lookups.has(key)){task.meaning=s.lookups.get(key);task.persist();return;}
            gloss.textContent='正在补充解释…';
            s.backlog.push(task);
            schedule();
          });
          item.append(fill);
        }
        const wrap=part(preview,'div','','display:flow-root;white-space:normal');
        read.style.marginTop='10px';
        wrap.append(read,item);
      }
      action('学习中心 ↗','打开 SpeakNatural 复习网页笔记',openApp);
      action('关闭','收起单词本',s.dismiss);
    }
    button('查看本页、今日或最近收藏','单词本',()=>notes());
    button('本机自动保存，随时查找或导出','随手记',()=>{
      s.dismiss();showCard();
      preview.classList.add('writing');
      globalThis.mountQuickMemo(preview,s.dismiss);
    });
    button('打开软件、调整划词或关闭浮窗','•••',()=>{
      s.dismiss();showCard();
      preview.append('阅读工具 · '+({local:'仅本地',follow:'智能',cloud:'仅云端'}[s.mode])+'\n');
      action('打开软件 ↗','打开 SpeakNatural',b=>openApp(b,'desktop'));
      action('划词方式','选择选中划词或指向划词',options);
      action('本页隐藏','刷新后可以再次显示',end);
      action('本站隐藏','不再自动显示，可在扩展面板恢复',async b=>{
        try{
          await chrome.storage.local.set({['hide:'+location.origin]:true});
          if(session===s)end();
        }catch{b.textContent='设置失败';}
      });
    });
    root.append(box);
    document.body.append(panel);
    place();
    foldLater();
    report(s);
  }
  function disconnect(s) {
    try{s.port?.disconnect();}catch{}
    s.port = null;
    s.busy = false;
  }
  function end() {
    const s = session;
    if (!s) return;
    session = null;
    disconnect(s);
    clearTimeout(s.timer);
    clearTimeout(s.menuTimer);
    clearTimeout(s.scrollTimer);
    s.observer?.disconnect();
    s.viewport?.disconnect();
    s.events.abort();
    for (const {host} of s.rendered.values()) { host.cleanup?.(); host.remove(); }
    s.dismiss();
    s.cleanup();
    s.panel.remove();
    s.cache.clear();
  }
  function toggle(s, resume = false) {
    if (!samePage(s)) return end();
    s.dismiss();
    s.paused = !(resume || s.paused);
    syncWatch(s);
    s.error = '';
    // 撤回尚未发给模型的正文，保留本页授权和已发出的响应。
    if(s.paused && s.busy && !s.activeSelection && s.port?.name==='reader'){
      try{s.port.postMessage({cancelPage:true});}catch(error){alive(s,error);}
    }
    for (const {host,display} of s.rendered.values()) host.style.setProperty('display',s.paused?'none':display,'important');
    report(s);
    schedule();
  }
  function schedule() {
    const s = session;
    if (!s || s.busy || document.hidden || !alive(s)) return;
    if ((s.queued||s.backlog.length) && samePage(s)) {
      const next = s.queued||s.backlog.shift();
      s.queued = null;
      return submit(s,[next.text],[],next);
    }
    if (s.timer || s.paused || s.error) return;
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
    if (s.busy || s.scrollTimer) return;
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
    const ready = [], navigation = [];
    const cloud=s.mode==='cloud';
    // 本地首批保持较小，先显示结果，后续短标签再合并。
    const limit = s.limit || (cloud || s.shortReady ? 16 : 8);
    const budget=cloud ? 3600 : 2100;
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
        ready.push({node,text,result:{value:cached.map(c=>c.value).join(' '),source:cached[0].source}});
        continue;
      }
      for (const [i,part] of parts.entries()) {
        if (texts.length >= limit || (texts.length >= 4 && size >= budget)) break;
        if (cached[i] || texts.includes(part) || size+part.length > 4500) continue;
        if(!cloud && texts.length>=8 && (size>640 || part.length>80))continue;
        if(texts.length>=4 && size+part.length>budget)continue;
        if (part.length <= 80 && node.closest('nav,footer,[role=navigation],[role=menu]')) navigation.push(texts.length);
        texts.push(part);
        size += part.length;
      }
    }
    for (const {node,result,text} of ready) draw(node,result,text);
    if (!texts.length) return report(s);
    submit(s,texts,navigation);
  }
  function submit(s,texts,navigation,selection = null) {
    if(!alive(s))return;
    try{dispatch(s,texts,navigation,selection);}
    catch(error){
      if(!alive(s,error))return;
      disconnect(s);
      s.activeSelection=null;
      s.error='连接中断，请重新打开扩展';
      if(selection){
        selection.problem=s.error;
        selection.failed?.(s.error);
        if(s.selection===selection)selection.display();
      }
      report(s);
    }
  }
  function dispatch(s,texts,navigation,selection){
    s.busy = true;
    s.activeSelection = selection;
    report(s);
    if (!s.port) {
      const port = s.port = chrome.runtime.connect({name:'reader'});
      port.onDisconnect.addListener(() => {
        if(!alive(s))return;
        void chrome.runtime.lastError;
        if (session !== s || s.port !== port) return;
        s.port = null;
        const failed=s.activeSelection;
        s.activeSelection=null;
        if(failed){
          failed.problem='查询连接中断，请重试';
          failed.failed?.(failed.problem);
          if(failed.follower)failed.follower.problem=failed.problem;
          if(s.selection && (s.selection===failed||s.selection===failed.follower))s.selection.display();
        }
        if (s.busy) {
          s.busy = false;
          s.error = '翻译连接已断开';
          report(s);
        }
      });
      port.onMessage.addListener(r => {
        if (session !== s || s.port !== port) return;
        s.busy = false;
        if(r.cancelled){report(s);schedule();return;}
        if (r.cloudBlocked) s.cloudBlocked = true;
        s.hits += r.hits || 0;
        if (r.hits !== s.pending.length) s.batches++;
        const selected = s.activeSelection;
        s.activeSelection = null;
        if (selected) {
          s.source = r.source || s.source;
          const value=r.translations?.[0];
          if(value && value.split('\n').filter(x=>x.trim()).length>=3){
            selected.meaning=value;
            s.lookups.set(selected.key,value);
            if (s.lookups.size > 100) s.lookups.delete(s.lookups.keys().next().value);
            selected.persist?.();
          }else{
            selected.meaning ||= value||'';
            selected.problem=r.error||'未获得完整解释，请重试。';
            selected.failed?.(selected.problem);
          }
          const follower=selected.follower;
          if(follower){
            follower.meaning=selected.meaning;
            follower.problem=selected.problem;
            follower.persist?.();
          }
          if(s.selection && (s.selection===selected||s.selection===follower))s.selection.display();
          report(s);
          schedule();
          return;
        }
        if (r.error || r.translations?.length !== s.pending.length) {
          if (s.pending.length > 4 && (!r.error || r.error.includes('格式不完整'))) {
            s.limit = 4;
            schedule();
            return;
          }

          if(!s.paused)s.error = r.error || '译文不完整';
          report(s);
          schedule();
          return;
        }
        s.source = r.source;
        if(s.pending.length>=8 && s.pending.every(t=>t.length<=80))s.shortReady=true;
        s.pending.forEach((t,i) => s.cache.set(t,{value:r.translations[i],source:r.source}));
        while (s.cache.size > 500) s.cache.delete(s.cache.keys().next().value);
        schedule();
      });
    }
    s.pending = texts;
    s.port.postMessage({texts,navigation,lookup:!!selection,context:selection?.sentence,mode:s.mode,cloudBlocked:!!s.cloudBlocked});
  }
  function start(mode,paused=false) {
    if (session?.mode === mode && samePage(session)) {
      return toggle(session,true);
    }
    const cloudBlocked = session?.cloudBlocked;
    end();
    const s = session = {mode,paused,backlog:[],batches:0,hits:0,cloudBlocked,url:location.href,rendered:new Map(),lookups:new Map(),cache:new Map(),events:new AbortController()};
    controls(s);
    const opt = {passive:true,signal:s.events.signal};
    window.addEventListener('resize',schedule,opt);
    document.addEventListener('visibilitychange',()=>{
      if(!alive(s))return;
      syncWatch(s);
      if(s.port?.name==='reader'){
        try{s.port.postMessage({hidden:document.hidden});}catch(error){alive(s,error);}
      }
      schedule();
    },opt);
    for (const type of ['pointerover','pointerout','focusin','focusout','transitionend','animationend','toggle']) {
      document.addEventListener(type,e=>{
        if (e.target.closest?.(menus + ',details,[aria-expanded],a,button') && !s.paused) menuChanged(s);
      },{...opt,capture:true});
    }
    window.addEventListener('scroll',()=>{
      if(s.paused||document.hidden)return;
      clearTimeout(s.scrollTimer);
      s.scrollTimer = setTimeout(()=>{s.scrollTimer=null; schedule();},110);
    },{...opt,capture:true});
    window.addEventListener('pagehide',end,opt);
    syncWatch(s);
    schedule();
  }
  globalThis.showReadingOwl=async()=>{
    if(session||!document.body||window.top!==window)return;
    const key='hide:'+location.origin;
    try{
      const prefs=await chrome.storage.local.get(['mode',key]);
      if(!session&&!prefs[key])start(prefs.mode||'follow',true);
    }catch(error){if(session)alive(session,error);}
  };
  chrome.runtime.onMessage.addListener(({action,mode},sender,reply) => {
    if (sender.id !== chrome.runtime.id || sender.tab) return;
    if (action === 'tools' && !session) start(mode,true);
    if (action === 'go') start(mode);
    if (action === 'stop') end();
    if (action === 'toggle' && session) {
      if(mode && mode!==session.mode) start(mode,true);
      else toggle(session);
    }
    const s = session;
    reply(s ? {mode:s.mode,batches:s.batches,hits:s.hits,pick:s.pick,paused:s.paused,error:s.error,message:[s.message,s.source].filter(Boolean).join(' · ')} : null);
  });
})();
