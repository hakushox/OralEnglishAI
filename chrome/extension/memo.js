(()=>{
// 随手记按条写入扩展本地存储。只在打开面板时取数，不经模型或网页存储。
globalThis.mountQuickMemo=async function(root,close){
  const storage=chrome.storage.local;
  const prefix='memo:';
  const url=location.href.split(/[?#]/)[0];
  const day=86400000;
  let current=null,all=[],history=false,limit=30,seq=0;
  function el(parent,tag,text,cls){
    const node=document.createElement(tag);
    if(cls)node.className=cls;
    node.textContent=text;
    parent.append(node);
    return node;
  }
  function button(parent,name,tip,fn){
    const b=el(parent,'button',name);
    b.title=b.dataset.tip=tip;
    b.onclick=e=>{b.blur();if(e.isTrusted)fn(b);};
    return b;
  }
  const shell=el(root,'div','','memo');
  el(shell,'style',`
    .memo{font:14px/1.55 system-ui;white-space:normal;color:#f7f0da}
    .memo header,.memo footer,.memo .tools{display:flex;gap:6px;align-items:center}
    .memo strong{color:#ffda92;font-size:17px;margin-right:auto}
    .memo button{border:none;font:12px system-ui;color:#f7da9b;background:#333831;padding:5px 9px;border-radius:12px;cursor:pointer}
    .memo textarea,.memo input{box-sizing:border-box;color:inherit;background:#232825;border:1px solid #41443c;border-radius:10px;padding:9px;width:100%;margin:10px 0 4px;font:14px/1.55 system-ui;outline-color:#f6cc83;resize:vertical}
    .memo small{font:11px system-ui;color:#a8b4aa;margin-right:auto}
    .memo article{border-top:1px solid #ffffff1c;padding:8px 0}
    .memo article .body{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;white-space:pre-wrap;text-align:left;width:100%;padding:0;background:none;color:inherit;font:14px/1.55 system-ui;border-radius:0}
    .memo .tools{margin-top:5px}
    .memo .tools button{font-size:11px;padding:3px 6px}
    @media(hover:hover){.memo article:not(:hover):not(:focus-within) .tools button{opacity:0}}
    .memo h4{margin:12px 0 4px;color:#94c8af;font:600 12px system-ui}
    .memo [hidden]{display:none!important}
  `);
  for(const event of ['keydown','keyup','keypress','input','paste','copy','cut']){
    shell.addEventListener(event,e=>{e.stopPropagation();if(e.key==='Escape')close();});
  }
  const head=el(shell,'header','');
  el(head,'strong','随手记');
  button(head,'搜索','查找内容、标题、网站或日期',()=>{
    search.hidden=!search.hidden;
    if(search.hidden){search.value='';render();editor.focus();}
    else search.focus();
  });
  button(head,'导出','导出全部随手记为本地 TXT 文件',()=>{
    const data=all.map(n=>[new Date(n.time).toLocaleString(),n.title,n.url,n.body].join('\n')).join('\n\n———\n\n');
    const link=document.createElement('a');
    link.href=URL.createObjectURL(new Blob(['\ufeff',data],{type:'text/plain;charset=utf-8'}));
    link.download='随手记.txt';
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),30000);
  });
  button(head,'清空','清空全部随手记，包括置顶和历史，10 秒内可撤销',async b=>{
    if(editor.disabled)return;
    b.disabled=editor.disabled=true;
    list.inert=true;
    try{
      const snapshot=await readAll();
      if(!snapshot.length){status.textContent='暂无随手记';return;}
      await storage.remove(snapshot.map(n=>n.id));
      all=[];
      search.value='';
      edit(null);
      status.textContent='已清空 '+snapshot.length+' 条 · 10 秒内可撤销';
      offerUndo(async()=>{
        await storage.set(Object.fromEntries(snapshot.map(n=>[n.id,n])));
        all=await readAll();
        render();
        status.textContent='已恢复';
      },10000);
    }catch{status.textContent='清空失败，请重试';}
    finally{list.inert=false;b.disabled=editor.disabled=false;}
  });
  button(head,'×','关闭随手记',close);
  const search=el(shell,'input','');
  search.hidden=true;
  search.type='search';
  search.placeholder='内容、网站、标题或日期';
  search.oninput=()=>{limit=30;render();};
  const editor=el(shell,'textarea','');
  editor.placeholder='记点什么…';
  editor.rows=3;
  editor.maxLength=50000;
  const bar=el(shell,'footer','');
  const status=el(bar,'small','读取中…');
  const undo=button(bar,'撤销','恢复刚删除的一条记录',()=>{});
  undo.hidden=true;
  let expiry;
  function offerUndo(fn,ms){
    clearTimeout(expiry);
    undo.hidden=false;
    undo.title=undo.dataset.tip=ms?'恢复刚清空的全部随手记':'恢复刚删除的一条记录';
    const hide=()=>{undo.hidden=true;undo.onclick=null;};
    if(ms)expiry=setTimeout(hide,ms);
    undo.onclick=async e=>{
      if(!e.isTrusted)return;
      undo.disabled=true;
      try{await fn();hide();}catch{status.textContent='恢复失败，请重试';}
      finally{undo.disabled=false;}
    };
  }
  button(bar,'＋ 新记','另写一条，当前内容已自动保存',()=>edit(null));
  const list=el(shell,'div','');
  function edit(note){
    current=note;
    editor.value=note?.body||'';
    editor.focus({preventScroll:true});
    editor.setSelectionRange(editor.value.length,editor.value.length);
    status.textContent=note?'编辑中 · 自动保存':'仅保存在本机';
    root.scrollTop=0;
    render();
  }
  function stamp(n){
    const d=new Date(n.time);
    return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
  }
  function change(n,remove=false){
    const rev=++seq;
    status.textContent='保存中…';
    const op=remove?storage.remove(n.id):storage.set({[n.id]:n});
    op.then(()=>{
      if(!shell.isConnected)return;
      all=all.filter(item=>item.id!==n.id);
      if(!remove)all.push(n);
      if(rev===seq)status.textContent=remove?'已删除':'✓ 已保存';
      if(!remove&&current?.id===n.id&&!search.value)return;
      render();
    }).catch(()=>{status.textContent='写入失败，请复制内容或导出后重试';});
  }
  function render(){
    list.replaceChildren();
    const q=search.value.trim().toLowerCase();
    const start=new Date().setHours(0,0,0,0);
    const yesterday=new Date(start);
    yesterday.setDate(yesterday.getDate()-1);
    const groups=['置顶','本页','今天','昨天','近七天','更早'];
    const rank=n=>n.pin?0:n.url===url&&n.time>=Date.now()-7*day?1:n.time>=start?2:n.time>=+yesterday?3:n.time>=Date.now()-7*day?4:5;
    const rows=all.filter(n=>q?[n.body,n.title,n.url,stamp(n)].join(' ').toLowerCase().includes(q):n.id!==current?.id)
      .sort((a,b)=>rank(a)-rank(b)||b.time-a.time);
    let count=0,last=-1;
    for(const n of rows){
      const group=rank(n);
      if(group===5&&!history&&!q){
        button(list,'查看更早的记录','展开七天前的随手记',()=>{history=true;render();});
        break;
      }
      if(++count>limit){
        button(list,'更多','继续查看记录',()=>{limit+=30;render();});
        break;
      }
      if(last!==group)el(list,'h4',groups[group]);
      last=group;
      const item=el(list,'article','');
      button(item,n.body,'点击编辑',()=>edit(n)).className='body';
      const tools=el(item,'div','','tools');
      const origin=new URL(n.url);
      const when=n.time>=start?new Date(n.time).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'}):stamp(n).slice(5);
      const meta=el(tools,'small',[origin.hostname,when].filter(Boolean).join(' · '));
      meta.title=n.title+' · '+stamp(n);
      button(tools,n.pin?'取消置顶':'置顶','置顶的便签始终显示',()=>{
        const updated={...n,pin:!n.pin};
        if(current?.id===n.id)current.pin=updated.pin;
        change(updated);
      });
      button(tools,'复制','复制整条文字',async b=>{
        try{await navigator.clipboard.writeText(n.body);b.textContent='已复制';}
        catch{edit(n);editor.select();status.textContent='已选中，请按复制快捷键';}
      });
      button(tools,'删除','移除该条，可在关闭前撤销',()=>{
        if(current?.id===n.id)edit(null);
        change(n,true);
        offerUndo(()=>change(n));
      });
    }
    if(q&&!rows.length)el(list,'small','未找到记录');
  }
  async function readAll(){
    const keys=storage.getKeys?(await storage.getKeys()).filter(k=>k.startsWith(prefix)):null;
    const data=await storage.get(keys);
    return Object.entries(data).filter(([key,n])=>key.startsWith(prefix)&&n?.id===key&&typeof n.body==='string').map(([,n])=>n);
  }
  editor.disabled=true;
  try{
    all=await readAll();
    if(!shell.isConnected)return;
    editor.disabled=false;
    edit(null);
    editor.oninput=()=>{
      if(!current&&!editor.value.trim())return;
      const note={...(current||{id:prefix+Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-'),url,title:document.title.slice(0,200)}),body:editor.value,time:Date.now()};
      if(!note.body.trim()){
        status.textContent='保留上次内容，删除请点列表中的删除';
        return;
      }
      current=note;
      change(note);
    };
  }catch{status.textContent='读取失败，请刷新页面';}
};
})();
