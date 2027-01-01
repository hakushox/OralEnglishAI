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
  function watch(s) {
    s.visible = new Set();
    s.fragments = new WeakMap();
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
      if (session !== s || !samePage(s) || s.paused) return;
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
    s.message = s.error || (s.pick ? '划选英文' : s.paused ? '原文模式' : s.busy ? '正在翻译…' : s.rendered.size ? (s.cloudBlocked && s.mode === 'follow' ? '未授权 · 已用本地' : '双语阅读') : '附近暂无英文内容');
    s.label.textContent = s.message;
    s.label.title = s.source || '';
    if (s.error) s.reveal();
    s.switcher.textContent = s.error ? '重试' : s.paused ? '双语' : '原文';
    s.pickButton.style.background = s.pick ? '#604922' : '#34332d';
    s.pickButton.textContent = s.pick ? '退出划词' : '划词';
    s.pickButton.setAttribute('aria-pressed', String(!!s.pick));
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
    const preview = s.preview = document.createElement('div');
    preview.style.cssText = 'position:absolute;width:min(300px,78vw);background:#191d1b;color:#faf5e9;padding:12px 15px;border:1px solid #ffffff30;border-radius:14px;box-shadow:0 6px 22px #0003;font:15px/1.6 system-ui;overflow:auto;overflow-wrap:anywhere;max-height:38vh';
    preview.hidden = true;
    root.append(preview);
    let highlight, dismissTimer;
    s.dismiss = ()=>{
      clearTimeout(dismissTimer);
      if (highlight) highlight.style.background = '';
      highlight = null;
      s.selection = s.queued = null;
      preview.hidden = true;
    };
    const hideLater = ()=>{
      clearTimeout(dismissTimer);
      dismissTimer=setTimeout(()=>{ if (!preview.matches(':hover,:focus-within')) s.dismiss(); },3000);
    };
    preview.onpointerenter=()=>clearTimeout(dismissTimer);
    preview.onpointerleave=()=>{ if (s.selection?.saved) hideLater(); };
    preview.onfocusout=preview.onpointerleave;
    preview.style.whiteSpace='pre-line';
    s.pickButton = button('双语时定位对应译段，原文时划选英文查义','划词',()=>{
      s.dismiss();
      s.pick = !s.pick;
      report(s);
      place();
    });
    function action(label,tip,fn) {
      const b=document.createElement('button');
      b.textContent=label;
      b.dataset.tip=b.title=tip;
      b.style.cssText='cursor:pointer;background:#f4cc80;border:0;border-radius:16px;padding:5px 12px;margin:8px 4px 0 0;color:#211a10;font:600 13px system-ui';
      b.onclick=e=>{b.blur(); if(e.isTrusted) fn(b);};
      preview.append(b);
    }
    function classify(text) {
      if (/^(?:would you|could you|point being|how about|what if)\b/i.test(text)) return '表达';
      if (/\bas .+ as\b|\bthe more\b|\bif .*would\b/i.test(text)) return '句型';
      if (/[.!?]$/.test(text) || text.split(/\s+/).length>8) return '语料';
      return /\s/.test(text) ? '短语' : '单词';
    }
    function choose(raw,text,sentence,item,suggestion) {
      s.dismiss();
      preview.replaceChildren();
      preview.hidden=false;
      preview.style[dock.right?'left':'right']='auto';
      preview.style[dock.right?'right':'left']='0';
      preview.style[dock.ratio>.5?'top':'bottom']='auto';
      preview.style[dock.ratio>.5?'bottom':'top']='calc(100% + 8px)';
      const line=document.createElement('div');
      const entry=s.selection={text,sentence,line,meaning:s.lookups.get(text) || s.cache.get(text)?.value || ''};
      const title=document.createElement('strong');
      title.textContent=text;
      title.style.color='#ffda92';
      preview.append(title,line);
      if (!s.paused) {
        if (item) {
          highlight=item.label;
          highlight.style.background='rgba(243,175,49,.38)';
          if (item.text===text) entry.meaning=item.result.value;
          if (highlight.style.position==='fixed') line.textContent=item.result.value;
        } else line.textContent='此处尚无对应译文';
      } else if (entry.meaning) line.textContent=entry.meaning;
      else {
        line.textContent='正在翻译…';
        s.queued=entry;
        schedule();
      }
      const kind=document.createElement('select');
      kind.style.cssText='background:#343731;color:#fff5da;border:0;padding:5px;border-radius:8px;margin-right:6px';
      kind.title='调整笔记类型';
      for (const k of ['单词','短语','表达','句型','语料','片段']) kind.add(new Option(k,k));
      kind.value=text===raw && suggestion && !suggestion.includes(' ') ? '片段' : classify(text);
      preview.append(kind);
      const send=async note=>{
        try { return await chrome.runtime.sendMessage({note}); } catch { return null; }
      };
      const seen=send({type:'seen',text});
      action('Save','保存到学习中心，包含完整语境和网页来源',async b=>{
        b.disabled=true;
        await seen;
        const r=await send({type:'save',text,sentence,kind:kind.value,meaning:entry.meaning,
          page:document.title.slice(0,300)});
        if (entry!==s.selection) return;
        if (!r?.ok) { b.disabled=false; b.textContent='重试保存'; return; }
        entry.saved=true;
        const head=document.createElement('small');
        head.style.color='#b8d9bf';
        head.textContent=(r.added?'✓ Saved':'已收录')+'  ·  本页今日 '+r.pageCount+'  ·  今日 '+r.today+'\n';
        const detail=entry.detail=document.createElement('div');
        detail.textContent=[entry.meaning,r.usage?.replace(/[#*_]/g,'').slice(0,120)].filter(Boolean).join('\n');
        const pos=sentence.indexOf(text);
        if (sentence!==text && pos>=0) {
          const mark=document.createElement('strong');
          mark.style.color='#ffda92';
          mark.textContent=text;
          detail.append('\n'+sentence.slice(0,pos),mark,sentence.slice(pos+text.length));
        }
        preview.replaceChildren(head,title,detail);
        if (!matchMedia('(prefers-reduced-motion: reduce)').matches)
          icon.animate([{transform:'rotate(0)'},{transform:'rotate(-18deg) translateY(-3px)'},{transform:'rotate(0)'}],{duration:480});
        const today=new Date().toDateString();
        const {reminded}=await chrome.storage.local.get('reminded');
        if (entry!==s.selection) return;
        if (reminded!==today && (r.today>=10 || r.previous)) {
          const hint=document.createElement('div');
          hint.style.cssText='margin-top:8px;padding:7px;border-radius:10px;background:#353931;font-size:13px';
          hint.textContent=r.today>=10?'今日已收录 '+r.today+' 条，有空去学习中心练一轮吧。':'这个表达见过了，已加入情境复习。';
          preview.append(hint);
          chrome.storage.local.set({reminded:today});
        }
        hideLater();
      });
      if (text!==raw) action('保留原选区','撤销自动补全',()=>choose(raw,raw,sentence,item,text));
      else if (suggestion) action(suggestion,'改为收录完整表达',()=>choose(raw,suggestion,sentence,item));
      seen.then(r=>{
        if (entry===s.selection && !entry.saved && r?.count>1) {
          const count=document.createElement('small');
          count.textContent='  查过 '+(r.count-1)+' 次';
          title.after(count);
        }
      });
    }
    const pick=e=>{
      if (!s.pick || !e.isTrusted || !samePage(s) || e.target===panel) return;
      if (e.type==='keyup' && !e.key.startsWith('Arrow')) return;
      s.dismiss();
      const sel=getSelection();
      if (!sel?.rangeCount || sel.isCollapsed) return;
      const range=sel.getRangeAt(0);
      const container=range.commonAncestorContainer;
      const parent=container.nodeType===1 ? container : container.parentElement;
      if (!parent || parent.closest(excluded) || mine.has(parent) ||
          [...parent.querySelectorAll(excluded)].some(n=>!mine.has(n) && range.intersectsNode(n))) return;
      const raw=sel.toString().trim().replace(/\s+/g,' ');
      if (!/[a-z]/i.test(raw) || raw.length>4500) return;
      let item;
      for(let n=parent;n&&!item;n=n.parentElement) item=s.rendered.get(n);
      const block=parent.closest('p,li,blockquote,h1,h2,h3,h4,td,div,article') || parent;
      const source=original(block);
      let sentence=raw,text=raw,suggestion;
      if (range.startContainer.nodeType===3 && source.length<=12000) {
        const before=document.createRange();
        before.selectNodeContents(block);
        before.setEnd(range.startContainer,range.startOffset);
        const offset=before.toString().replace(/^\s+/,'').replace(/\s+/g,' ').length;
        const pos=source.indexOf(raw,offset);
        if(pos>=0) {
          const part=new Intl.Segmenter('en',{granularity:'sentence'}).segment(source).containing(pos);
          sentence=part?.segment.includes(raw)?part.segment.trim():source;
          if (/^[a-z]+$/i.test(raw)) {
            const left=source.slice(0,pos).match(/[a-z'-]+$/i)?.[0]||'';
            const right=source.slice(pos+raw.length).match(/^[a-z'-]+/i)?.[0]||'';
            text=left+raw+right;
            suggestion=source.slice(pos).match(/^[a-z]+(?: (?:me|him|her|you|it|them|us))? (?:in to|out of|up|down|onto|on|off|in|out|back|over|away)\b/i)?.[0];
          }
        }
      }
      choose(raw,text,sentence,item,suggestion);
    };
    for (const type of ['pointerup','keyup']) document.addEventListener(type,pick,{signal:s.events.signal});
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
    clearTimeout(s.menuTimer);
    clearTimeout(s.scrollTimer);
    s.observer.disconnect();
    s.viewport.disconnect();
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
    s.paused = !(resume || s.error || s.paused);
    s.error = '';
    // 暂停时不再提交新批次，保留本页授权和已发出的响应。
    for (const {host,display} of s.rendered.values()) host.style.setProperty('display',s.paused?'none':display,'important');
    report(s);
    schedule();
  }
  function schedule() {
    const s = session;
    if (!s || s.busy || s.error || document.hidden) return;
    if (s.pick && s.queued && samePage(s)) {
      const next = s.queued;
      s.queued = null;
      return submit(s,[next.text],[],next);
    }
    if (s.timer || s.paused) return;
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
    if (s.scrollTimer) return;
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
    const limit = s.limit || (s.mode === 'cloud' ? 16 : 8);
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
        if (texts.length >= limit || (texts.length >= 4 && size >= 1200)) break;
        if (cached[i] || texts.includes(part) || size+part.length > 4500) continue;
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
    s.busy = true;
    s.activeSelection = selection;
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
        s.hits += r.hits || 0;
        if (r.hits !== s.pending.length) s.batches++;
        const selected = s.activeSelection;
        s.activeSelection = null;
        if (selected) {
          s.source = r.source || s.source;
          if (s.selection === selected) {
            const value = r.translations?.[0];
            selected.meaning = value || '';
            selected.line.textContent = value || r.error || '没有译文，请重新划选';
            if (selected.saved && value) selected.detail?.prepend(value+'\n');
            if (value) {
              s.lookups.set(selected.text,value);
              if (s.lookups.size > 100) s.lookups.delete(s.lookups.keys().next().value);
            }
          }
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
    s.port.postMessage({texts,navigation,lookup:!!selection,mode:s.mode,cloudBlocked:!!s.cloudBlocked});
  }
  function start(mode,paused=false) {
    if (session?.mode === mode && samePage(session)) {
      return toggle(session,true);
    }
    const cloudBlocked = session?.cloudBlocked;
    end();
    const s = session = {mode,paused,batches:0,hits:0,cloudBlocked,url:location.href,rendered:new Map(),lookups:new Map(),cache:new Map(),events:new AbortController()};
    controls(s);
    const opt = {passive:true,signal:s.events.signal};
    for (const type of ['resize','visibilitychange']) window.addEventListener(type,schedule,{...opt,capture:true});
    for (const type of ['pointerover','pointerout','focusin','focusout','transitionend','animationend','toggle']) {
      document.addEventListener(type,e=>{
        if (e.target.closest?.(menus + ',details,[aria-expanded],a,button') && !s.paused) menuChanged(s);
      },{...opt,capture:true});
    }
    window.addEventListener('scroll',()=>{
      clearTimeout(s.scrollTimer);
      s.scrollTimer = setTimeout(()=>{s.scrollTimer=null; schedule();},110);
    },{...opt,capture:true});
    window.addEventListener('pagehide',end,opt);
    watch(s);
    schedule();
  }
  chrome.runtime.onMessage.addListener(({action,mode},sender,reply) => {
    if (sender.id !== chrome.runtime.id || sender.tab) return;
    if (action === 'tools' && !session) start(mode,true);
    if (action === 'go') start(mode);
    if (action === 'stop') end();
    if (action === 'toggle' && session) toggle(session);
    const s = session;
    reply(s ? {mode:s.mode,batches:s.batches,hits:s.hits,pick:s.pick,paused:s.paused,error:s.error,message:[s.message,s.source].filter(Boolean).join(' · ')} : null);
  });
})();
