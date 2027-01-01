// 网页笔记单独保存，复习时才提交当前条目的学习材料。
(()=>{
  const shelf=$('#reading-notes'), quiz=$('#reading-round');
  let items=[], today='', busy=false;
  const button=(label,tip,action)=>'<button class="pill" data-tip="'+tip+'" data-reading="'+action+'">'+label+'</button>';
  function render() {
    const q=$('#reading-find').value.trim().toLowerCase();
    const list=items.filter(n=>[n.title,n.kind,...n.examples.flatMap(e=>[e.meaning,e.sentence,e.page])].join(' ').toLowerCase().includes(q));
    const due=items.filter(n=>n.due<=today);
    $('#reading-summary').textContent='待复习 '+due.length+'  ·  共 '+items.length+' 条';
    $('#reading-start').disabled=!due.length || busy;
    shelf.innerHTML=list.map(n=>{
      const first=n.examples[0];
      const examples=n.examples.map(e=>{
        const i=e.sentence.toLowerCase().indexOf(n.title.toLowerCase());
        const j=i+n.title.length;
        const sentence=i<0?esc(e.sentence):esc(e.sentence.slice(0,i))+'<mark>'+esc(e.sentence.slice(i,j))+'</mark>'+esc(e.sentence.slice(j));
        return '<p>'+sentence+'</p>'+(e.meaning?'<p>'+esc(e.meaning)+'</p>':'')+'<small>'+esc(e.page)+' · '+esc(new URL(e.site).hostname)+' · '+esc(e.day)+'</small>';
      }).join('');
      return '<details data-note="'+n.id+'"><summary><strong>'+esc(n.title)+'</strong> · '+esc(n.kind)+' · '+n.examples.length+' 个语境'+
        '<small>'+esc((first.meaning || first.sentence).split('\n')[0])+'</small></summary>'+examples+
        (n.feedback?'<p>上次反馈 · '+esc(n.feedback)+'</p>':'')+
        '<div class="row">'+button('练 '+n.depth+' 题','根据当前语境生成开放题','train')+
        '<small>'+(n.due<=today?'待复习':esc(n.due)+' 复习')+'</small>'+button('移除','仅移除这条网页笔记和它的复习进度','remove')+'</div></details>';
    }).join('') || (items.length?'没有匹配的网页笔记':'在 Chrome 猫头鹰中开启划词，选中英文后点 Save。');
  }
  async function load(){
    const r=await localAction('notebook/list');
    if(!r.ok){shelf.textContent=r.msg;return;}
    items=r.items;
    today=r.today;
    render();
  }
  async function round(note, state) {
    if(busy || !note) return;
    const data={id:note.id};
    if(state){
      data.revision=state.revision;
      data.answers=Array.from(quiz.querySelectorAll('textarea'),el=>el.value.trim());
      if(data.answers.some(a=>!a)) return toast('请完成每道题。');
    }
    busy=true;
    quiz.hidden=false;
    const last=quiz.querySelector('button');
    if(last) last.disabled=true;
    if(!state) quiz.replaceChildren();
    const status=document.createElement('p');
    status.textContent=state?'正在核对本轮回答…':'正在准备新情境…';
    quiz.append(status);
    quiz.scrollIntoView({block:'nearest'});
    const r=await localAction('notebook/round',data);
    busy=false;
    status.remove();
    if(last) last.disabled=false;
    if(!r.ok){if(!state) quiz.hidden=true;return toast(r.msg);}
    quiz.innerHTML='<strong>'+esc(note.title)+'</strong><small>'+esc(r.source||'')+'</small>';
    if(state){
      quiz.innerHTML+='<p>'+(r.passed?'本轮通过':'下次重点练习')+' · '+esc(r.due)+' 复习 · '+r.depth+' 题</p>'+
        state.questions.map((q,i)=>'<p>'+esc(q)+'<br>'+esc(data.answers[i])+'</p>').join('')+
        '<p>'+esc(r.feedback)+'</p>'+button('完成','返回学习中心','close');
      quiz.querySelector('button').onclick=()=>{quiz.hidden=true;quiz.replaceChildren();};
      await load();
    }else{
      quiz.innerHTML+=r.questions.map((q,i)=>'<label>'+(i+1)+' · '+esc(q)+'<textarea rows="2" maxlength="3000" placeholder="写下你的回答"></textarea></label>').join('')+
        button('提交本轮','一次核对全部回答，记录下一次复习时间','submit');
      quiz.querySelector('button').onclick=()=>round(note,r);
    }
  }
  shelf.onclick=async e=>{
    const b=e.target.closest('button');
    if(!b||busy) return;
    b.blur();
    const note=items.find(n=>n.id===Number(b.closest('details').dataset.note));
    if(b.dataset.reading==='train') return round(note);
    if(!confirm('移除这条网页笔记及全部语境、复习进度？原生词本不受影响。'))return;
    const r=await localAction('notebook/remove',{id:note.id});
    if(r.ok){quiz.hidden=true;await load();}else toast(r.msg);
  };
  $('#reading-find').oninput=render;
  $('#reading-start').onclick=()=>round(items.find(n=>n.due<=today));
  $('#reading-refresh').onclick=load;
  $('[data-view="archive"]').addEventListener('click',load);
  if(location.hash==='#learning'){
    const open=()=>{
      if(runtimeInfo) $('[data-view="archive"]').click();
      else if(performance.now()<12000) setTimeout(open,150);
    };
    open();
  }
  window.addEventListener('focus',()=>{if(shelf.getClientRects().length) load();});
})();
