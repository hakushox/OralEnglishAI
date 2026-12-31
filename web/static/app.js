'use strict';
const page = crypto.randomUUID();

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

/* ========== 流式读取：后端按行返回 JSON ========== */
async function stream(url, body, onChunk, signal) {
  try {
    await readStream(url, body, onChunk, signal);
  } catch (error) {
    if (signal?.aborted) throw error;
    onChunk({error: '回答中断，请检查连接后重试'});
  }
}

async function readStream(url, body, onChunk, signal) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({...body,page}), signal,
  });
  if (!res.ok || !res.body) throw Error();
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      buf += dec.decode();
      if (buf.trim()) onChunk(JSON.parse(buf));
      break;
    }
    buf += dec.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop();
    for (const line of lines) {
      if (line.trim()) onChunk(JSON.parse(line));
    }
  }
}

// 保留来源原文供悬停核对，短名只省去厂商路径和本地量化后缀。
function sourceText(source) {
  return (source || '').replace(/^本地 \/ /, 'Ollama / ').replace(/^cloudflare \/ /, 'CF / ').replace(/^groq \/ /, 'Groq / ')
    .replace(/ \/ (?:[^/ ]+\/)+/, ' · ').replace(' / ', ' · ');
}

// 历史对话也使用生成时的额度，避免用当前余额覆盖旧记录。
function setOrigin(tag, source) {
  const [model, ...parts] = source.split(' · ');
  const quota = parts.filter(x => !x.startsWith('切换：'));
  const reasons = parts.filter(x => x.startsWith('切换：')).map(x => x.slice(3));
  tag.textContent = sourceText(model);
  if (reasons.length) {
    const note = document.createElement('span');
    note.className = 'route-reason';
    note.textContent = ' · ' + reasons.join('，') + '，已切换';
    tag.append(note);
  }
  delete tag.dataset.tip;
  if (/^(本地|ollama)\s*\//i.test(model)) return;
  const details = quota.map(line => line.replace(/余 (\d+)次\/日/, '当日剩余 $1 次')
    .replace(/余 (\d+)T\/分/, '当分钟剩余 $1 Token'));
  tag.dataset.tip = model + '\n' + (details.length ?
    '生成时的额度快照\n' + details.join('\n') : '本次回复未提供剩余额度');
}

function stamp(element, source) {
  if (!source || !element) return;
  const tag = document.createElement('small');
  tag.className = 'origin';
  setOrigin(tag, source);
  element.append(tag);
}

/* ========== 词级 diff（LCS） ========== */
function diffWords(a, b) {
  const A = a.split(/\s+/).filter(Boolean);
  const B = b.split(/\s+/).filter(Boolean);
  const m = A.length, n = B.length;
  // 长文避免创建过大的二维矩阵。
  if (m * n > 2000000) return null;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = A[i] === B[j]
        ? dp[i + 1][j + 1] + 1
        : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out = [];
  let i = 0, j = 0;
  while (i < m && j < n) {
    if (A[i] === B[j]) { out.push({ t: 'eq', a: A[i], b: B[j] }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push({ t: 'del', a: A[i] }); i++; }
    else { out.push({ t: 'ins', b: B[j] }); j++; }
  }
  while (i < m) out.push({ t: 'del', a: A[i++] });
  while (j < n) out.push({ t: 'ins', b: B[j++] });
  return out;
}

const esc = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

/* ========== 极简 markdown 渲染 ==========
   模型回答里只会出现标题、加粗、行内代码、无序列表这几种，
   够用就行，不值得为此引一个 CDN 依赖（这是本地程序，应当断网也能开界面）。
   嵌套列表会被拍平成一层，可以接受。 */
function mdToHtml(src) {
  const inline = (s) => s
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')          // 必须先于斜体，否则 ** 会被拆成两个斜体
    .replace(/\*([^*\n]+)\*/g, '<i>$1</i>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/&lt;br\s*\/?&gt;/g, '<br>');           // 模型偶尔混着吐原生 <br>，只放行这一个标签

  // 表格：模型做 A/B 对比时几乎必用，而"两个词有什么区别"正是这个 app 的高频问题
  const table = (lines) => {
    const rows = lines.map((l) => l.replace(/^\||\|$/g, '').split('|').map((c) => c.trim()));
    const body = rows.filter((r) => !r.every((c) => /^:?-{2,}:?$/.test(c)));
    if (!body.length) return '';
    const [head, ...rest] = body;
    return '<table><thead><tr>' + head.map((c) => `<th>${inline(c)}</th>`).join('') +
      '</tr></thead><tbody>' +
      rest.map((r) => '<tr>' + r.map((c) => `<td>${inline(c)}</td>`).join('') + '</tr>').join('') +
      '</tbody></table>';
  };

  let html = '', inList = false, buf = [];
  const flushList = () => { if (inList) { html += '</ul>'; inList = false; } };
  const flushTable = () => { if (buf.length) { html += table(buf); buf = []; } };

  for (const raw of esc(src).split('\n')) {
    const line = raw.trim();

    if (line.startsWith('|') && line.length > 1) { flushList(); buf.push(line); continue; }
    flushTable();

    const li = line.match(/^[*\-+]\s+(.*)$/);
    if (li) {
      if (!inList) { html += '<ul>'; inList = true; }
      html += `<li>${inline(li[1])}</li>`;
      continue;
    }
    flushList();
    if (!line || /^(-{3,}|_{3,})$/.test(line)) continue;

    const h = line.match(/^#{1,4}\s+(.*)$/);
    const q = line.match(/^&gt;\s*(.*)$/);           // esc() 已经把 > 转成了 &gt;
    // 模型爱用「1. **小节名**：正文」或整行加粗当小节标题
    // （WORD_PARSE_SYSTEM_PROMPT 和纠错分析都是这个格式），单独排版才不糊成一团
    const numSec = line.match(/^(\d+)[.、]\s*\*\*(.+?)\*\*[:：]?\s*(.*)$/);
    const boldSec = line.match(/^\*\*(.+?)\*\*[:：]?$/);
    if (h) html += `<div class="md-h">${inline(h[1])}</div>`;
    else if (numSec) {
      html += `<div class="md-sec"><i class="md-num">${numSec[1]}</i>${inline(numSec[2])}</div>`;
      if (numSec[3]) html += `<p>${inline(numSec[3])}</p>`;
    } else if (boldSec) html += `<div class="md-sec">${inline(boldSec[1])}</div>`;
    else if (q) {
      const play = /[a-z]/i.test(q[1]) && !/[一-鿿]/.test(q[1])
        ? '<button class="ico example-play" data-tip="朗读这条例句" aria-label="朗读例句"><svg class="glyph" aria-hidden="true" viewBox="0 0 24 24"><path d="M3 9H7L12 5V19L7 15H3Z M16 8Q19 12 16 16 M19 5Q25 12 19 19"/></svg></button>' : '';
      html += '<blockquote><span>' + inline(q[1]) + '</span>' + play + '</blockquote>';
    }
    else html += `<p>${inline(line)}</p>`;
  }
  flushList(); flushTable();
  return html;
}

const wrapWords = (words) =>
  words.map((w) => `<span class="w">${esc(w)}</span>`).join(' ');

function renderDiff(draft, revised) {
  // 把连续的同类改动并成一段，避免每个词单独套一个色块，视觉上太碎
  const groups = [];
  const changes = diffWords(draft, revised);
  if (!changes) {
    $('#p-draft').textContent = draft;
    $('#p-min').textContent = revised;
    $('#min-title').textContent = '最小修改 · 长文不逐词标记';
    return;
  }
  for (const p of changes) {
    const word = p.t === 'del' ? p.a : p.b;
    const last = groups[groups.length - 1];
    if (last && last.t === p.t) last.words.push(word);
    else groups.push({ t: p.t, words: [word] });
  }

  let dh = '', rh = '', k = 0;
  for (const g of groups) {
    const delay = `animation-delay:${k++ * 70}ms`;
    if (g.t === 'eq') {
      dh += wrapWords(g.words) + ' ';
      rh += `<span class="grp" style="${delay}">${wrapWords(g.words)}</span> `;
    } else if (g.t === 'del') {
      dh += `<span class="del" style="${delay}">${wrapWords(g.words)}</span> `;
    } else {
      rh += `<span class="grp ins" style="${delay}">${wrapWords(g.words)}</span> `;
    }
  }
  $('#p-draft').innerHTML = dh;
  $('#p-min').innerHTML = rh;
}

/* ========== 语音播放 + 跟读高亮 ========== */
function msg(text) {
  const box = $('#p-msg');
  if (!box) return;
  box.textContent = text;
  if (text) setTimeout(() => { if (box.textContent === text) box.textContent = ''; }, 4000);
}

const palette = $('#theme');
palette.value = document.documentElement.dataset.theme;
palette.onchange = () => {
  document.documentElement.dataset.theme = palette.value;
  localStorage.setItem('sn-theme', palette.value);
  palette.blur();
};

/* ========== 导航 ========== */
$$('.nav button').forEach((b) => {
  b.addEventListener('click', () => {
    $$('.nav button').forEach(x => {
      x.classList.remove('on');
      x.removeAttribute('aria-current');
    });
    b.setAttribute('aria-current', 'page');
    b.blur();
    $$('.view').forEach((v) => v.classList.remove('on'));
    b.classList.add('on');
    $('#v-' + b.dataset.view).classList.add('on');
    closePop();
    stopSpeech();
    showRoute();
    if (b.dataset.view === 'archive') loadArchive();
    if (b.dataset.view === 'word') refreshWordCount();   // 只更新计数，不自动打开某个词
    if (b.dataset.view === 'parse') refreshParseCount();
    if (b.dataset.view === 'chat') refreshChatCount();
  });
});

// 保存期间防止切换到下一条后，旧笔记写到新结果上。
async function saveRound(button, url, body) {
  const next = $('.next-action', button.parentElement);
  const stage = button.closest('.stage');
  stage.dataset.saving = 'true';
  next.disabled = true;
  try { return await post(url, body); }
  finally { delete stage.dataset.saving; next.disabled = false; }
}

for (const button of $$('.next-action, .note-action')) {
  button.addEventListener('click', () => button.blur());
}

/* ==================== 练习 ==================== */
let state = { draft: '', revised: '' };

/* 递进式阶段：① 输入 → ② 改写 → ③ 解析 → ④ 追问
   显隐和尺寸全由 CSS 的 [data-stage] 规则管，这里只负责改这一个属性。 */
function setStage(n) {
  const stage = $('#p-stage');
  if (stage.dataset.stage === String(n)) return;
  stage.dataset.stage = String(n);
  // 重新触发滑入动画：光改 data-stage 不会让已经播过的 animation 再跑一次
  $$('.slide-up', stage).forEach((el) => {
    el.style.animation = 'none';
    void el.offsetWidth;
    el.style.animation = '';
  });
}

function resetStage() {
  $('#p-partial').hidden = true;
  stopSpeech();
  state = { draft: '', revised: '' };
  $('#p-input').value = '';
  $('#p-why-input').value = '';
  $('#p-draft').innerHTML = '';
  $('#p-revised').innerHTML = '';
  $('#p-thread').innerHTML = '';
  $('#p-src').textContent = '';
  delete $('#p-src').dataset.tip;
  msg('');
  $('#p-save').textContent = '等待批改';
  $('#p-save').disabled = false;
  $('#p-save-note').textContent = '保存讨论笔记';
  $('#p-save-note').disabled = false;
  $('#p-saved').innerHTML = '';
  $('#p-deck').innerHTML = '';
  $('#p-pager').hidden = true;
  $('#p-foot').hidden = true;
  $('#p-section').classList.remove('open');
  setStage(1);
  $('#p-input').focus();
}


const scene = $('#scene');
scene.value = localStorage.getItem('sn-scene') || '日常口语';
scene.onchange = () => localStorage.setItem('sn-scene', scene.value);
async function correct() {
  const text = $('#p-input').value.trim();
  if (!text) return;
  stopSpeech();
  state = {draft:text, revised:'', minimal:'', scene:scene.value, record_id:crypto.randomUUID()};
  const attempt = state;
  $('#p-partial').hidden = true;
  $('#p-min').textContent = '正在批改…';
  $('#min-title').textContent = '最小修改';
  $('#natural-title').textContent = state.scene + ' · 地道版';
  $('#p-src').textContent = '';
  delete $('#p-src').dataset.tip;
  $('#p-again').disabled = true;
  $('#p-again').classList.remove('pulse');
  $('#p-why').disabled = true;
  $('#p-input').value = '';
  setStage(2);
  // 换了新句子，上一句的解析线索和存档状态都得清掉 ——
  // 不清的话前一句的追问会挂在新句子下面（走「换一句继续练」时 resetStage 会清，
  // 但直接在 ① 里改一句再提交不经过那条路）
  $('#p-thread').innerHTML = '';
  $('#p-saved').innerHTML = '';
  $('#p-deck').innerHTML = '';
  $('#p-pager').hidden = true;
  $('#p-foot').hidden = true;
  $('#p-section').classList.remove('open');
  $('#p-draft').textContent = text;
  const rev = $('#p-revised');
  rev.textContent = '';
  rev.classList.add('caret');

  msg('');
  $('#p-save').textContent = '等待批改';
  $('#p-save').disabled = true;
  $('#p-save-note').textContent = '保存讨论笔记';
  $('#p-save-note').disabled = false;
  let error, partial, origin;
  await stream('/api/practice/correct', { text, scene:state.scene, order:legacyOrder() }, m => {
    if (attempt !== state) return;
    if (m.delta) state.revised = m.delta;
    if (m.minimal) state.minimal = m.minimal;
    if (m.partial) partial = m.partial;
    if (m.source) { origin = m.source; setOrigin($('#p-src'), m.source); }
    error = m.warn || m.error || error;
  });
  if (attempt !== state) return;
  rev.classList.remove('caret');
  if (error || !state.minimal || !state.revised) {
    resetStage();
    $('#p-input').value = text;
    if (partial?.minimal || partial?.natural) {
      const box = $('#p-partial');
      $('.label', box).textContent = partial.minimal ? '最小修改 · 地道版暂缺' : '地道表达 · 最小修改暂缺';
      $('.en', box).textContent = partial.minimal || partial.natural;
      setOrigin($('.origin', box), origin || '');
      box.hidden = false;
    }
    toast(error || '批改结果不完整，请重试');
    return;
  }
  renderDiff(state.draft, state.minimal);
  if (state.draft === state.minimal) $('#min-title').textContent = '最小修改 · 与原句相同';
  if (state.minimal === state.revised) $('#natural-title').textContent += '（与最小修改相同）';
  rev.innerHTML = wrapWords(state.revised.split(/\s+/));
  $('#p-again').disabled = false;
  $('#p-why').disabled = false;
  saveCorrection(attempt);
  if ($('#v-practice').classList.contains('on')) speak(rev, state.revised, $('#p-play-rev'));
}

$('#p-play-min').onclick = e => speak($('#p-min'), state.minimal, e.currentTarget);
$('#p-go').addEventListener('click', correct);
$('#p-input').addEventListener('input', () => { $('#p-partial').hidden = true; });
$('#p-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) correct();
});
$('#p-play-draft').addEventListener('click', (e) => speak($('#p-draft'), state.draft, e.currentTarget));
$('#p-play-rev').addEventListener('click', (e) => speak($('#p-revised'), state.revised, e.currentTarget));

async function saveCorrection(record) {
  if (!record.revised || !record.minimal) return;
  const button = $('#p-save');
  button.disabled = true;
  button.textContent = '正在保存…';
  const r = await post('/api/practice/save', record);
  if (r.ok) {
    refreshTotal();
    refreshPracticeCount();
    if ($('#p-section').classList.contains('open')) loadPracticeBook();
  }
  if (record !== state) {
    if (!r.ok) toast('上一条练习未能保存', '重试', () => post('/api/practice/save', record));
    return;
  }
  button.textContent = r.ok ? '✓ 已自动保存' : '重试保存';
  button.disabled = !!r.ok;
  if (!r.ok) toast(r.msg || '未能保存练习，请重试');
}
$('#p-save').onclick = () => saveCorrection(state);

/* ========== 解析线索：每轮一条，旧的折叠成一行 ==========
   之前是一张卡片被反复清空重写，追问会把上一轮的分析擦掉。
   现在每轮独立成 .round，点标题头展开/收起，随时能翻回去看。 */
function addRound(title, threadSel = '#p-thread') {
  const thread = $(threadSel);
  $$('.round', thread).forEach((r) => r.classList.remove('open'));   // 新的一轮进来，旧的收起

  const n = $$('.round', thread).length + 1;   // 序号：收起后能看出聊到第几轮
  const el = document.createElement('div');
  el.className = 'round open';
  el.innerHTML = `
    <button class="round-head" data-tip="展开本轮内容或收起"><i class="round-num">${n}</i><span>${esc(title)}</span><span class="chev">⌄</span></button>
    <div class="round-body"><div class="card md"></div></div>`;
  thread.appendChild(el);

  $('.round-head', el).addEventListener('click', () => {
    const wasOpen = el.classList.contains('open');
    $$('.round', thread).forEach((r) => r.classList.remove('open'));
    if (!wasOpen) el.classList.add('open');
  });
  return el;
}

async function askWhy(url, body, title) {
  const attempt = state;
  const round = addRound(title);
  let failed = false;
  const md = $('.md', round);
  let raw = '', origin = '';
  md.classList.add('caret');
  // 流式阶段先按纯文本追加 —— markdown 语法跨行，边收边渲染会一直闪烂格式
  await stream(url, body, (m) => {
    if (m.source) origin = m.source;
    if (m.delta) { raw += m.delta; md.textContent = raw; }
    if (m.warn || m.error) { failed = true; msg(m.warn || m.error); }
  });
  md.classList.remove('caret');
  if (raw.trim()) md.innerHTML = mdToHtml(raw);
  stamp(md.parentElement, origin);

  if (attempt !== state) return;
  if (failed || !raw.trim()) {
    if (body.question) $('#p-why-input').value = body.question;
    else { setStage(2); toast('分析未完成，请再点一次「想知道为什么这么改」'); }
    return;
  }
  $('#p-save-note').disabled = false;
  $('#p-save-note').textContent = '保存讨论笔记';
  setStage(4);                           // 读完了，追问框和保存按钮才一起滑进来
}

$('#p-save-note').addEventListener('click', async (e) => {
  const btn = e.target;
  const label = btn.textContent;
  btn.textContent = '正在总结…';
  btn.disabled = true;
  const r = await saveRound(btn, '/api/practice/save-note', state);
  if (r.ok) {
    refreshTotal();
    refreshPracticeCount();
    btn.textContent = '✓ 已存入记录';
    $('#p-again').classList.add('pulse');
    // 把实际存进去的那段话显示出来 —— 后端本来就返回了，之前前端丢掉了，
    // 等于让用户存了一段自己没读过的东西进档案
    $('#p-saved').innerHTML =
      `<div class="card slide-up" style="margin-top:12px">
         <div class="label acc">${r.summarized ? '存进记录的总结' : '存进记录的内容'}</div>
         <div class="md"></div>
       </div>`;
    $('#p-saved .md').innerHTML = mdToHtml(r.note || '');
    stamp($('#p-saved .md'), r.source);
    $('#p-deck').innerHTML = '';               // 记录变了，下次展开重新取
    $('#p-pager').hidden = true;
    $('#p-foot').hidden = true;
    $('#p-section').classList.remove('open');
  } else {
    btn.textContent = label;
    btn.disabled = false;
    msg(r.msg || '保存失败');
  }
});

$('#p-why').addEventListener('click', () => {
  setStage(3);
  askWhy('/api/practice/why', state, '为什么这么改');
});

$('#p-again').addEventListener('click', resetStage);

/* 就地翻看最近记录，对应终端版练习循环里的 /doc（它也是只打印最近 3 条）。
   复用档案页的接口和卡片样式，不用动后端。 */
$('#p-recent').addEventListener('click', (e) => {
  e.currentTarget.blur();                    // 留着焦点的话按方向键会给它画焦点框
  const sec = $('#p-section');
  if (sec.classList.contains('open')) {      // 再点一次收起
    sec.classList.remove('open');
    $('#p-deck').innerHTML = '';
    $('#p-pager').hidden = true;
    $('#p-foot').hidden = true;
    activeDeck = null;
    return;
  }
  sec.classList.add('open');
  loadPracticeBook();
});

/* 输入框统一走这个：键盘和按钮两条路都要有，不能只留快捷键。
   单行 input 用回车提交；textarea 里回车是换行，改用 ⌘/Ctrl + 回车。 */
function bindSend(inputSel, buttonSel, handler) {
  const input = $(inputSel);
  const multiline = input.tagName === 'TEXTAREA';
  const fire = () => {
    const value = input.value.trim();
    const stage = input.closest('.stage');
    if (!value || $(buttonSel).disabled) return;
    if (stage?.dataset.saving) { toast('请等笔记保存完成'); return; }
    input.value = '';
    $(buttonSel).disabled = true;
    const next = stage?.querySelector('.next-action');
    const followup = ['#p-why-input', '#w-more', '#s-more'].includes(inputSel);
    const save = followup && stage.querySelector('.note-action:enabled');
    if (save) save.disabled = true;
    if (next) next.disabled = true;
    Promise.resolve(handler(value)).finally(() => {
      $(buttonSel).disabled = false;
      if (next) next.disabled = false;
      if (save) save.disabled = false;
    });
  };
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing) return;
    if (multiline && !(e.metaKey || e.ctrlKey)) return;
    e.preventDefault();
    fire();
  });
  $(buttonSel).addEventListener('click', fire);
}

bindSend('#p-why-input', '#p-why-send',
  (question) => askWhy('/api/practice/why/followup', { question }, question));

/* ========== 录音 + 转写：每个输入框各管各的 ==========
   录到的文字只填进自己那个框，不切换页面状态 ——
   说话是一种输入方式，不该等于"开始新对话"。
   语言按框的性质走（data-lang）：造句/句子/查词框说英文，追问框和英语答疑说中文。 */
const BARS = 14;        // 波形缩成麦克风旁边一小条，条数也跟着减

/* 浏览器自带的实时识别，只用来做录音过程中的字幕预览。
   为什么不用 whisper 做实时：实测 large-v3-turbo 在 CPU 上转写 7 秒音频要 4 秒，
   每秒重转一遍整个缓冲区根本跟不上（终端版 listen() 就是这么做的，所以很卡）。
   浏览器这个是瞬时的、零 CPU，代价是音频要经 Google 的服务器。
   最终定稿仍然用本地 whisper —— 它更准，而且保留语法错误（练习需要）。 */
function startLiveCaption(lang, onText) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) return null;
  try {
    const sr = new SR();
    sr.lang = lang === 'zh' ? 'zh-CN' : lang === 'en' ? 'en-US' : navigator.language;
    sr.continuous = true;
    sr.interimResults = true;
    let settled = '';
    sr.onresult = (e) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) settled += r[0].transcript;
        else interim += r[0].transcript;
      }
      onText((settled + interim).trim());
    };
    sr.onerror = () => {};            // no-speech / aborted 之类不用管，波形还在
    sr.start();
    return sr;
  } catch (err) {
    return null;
  }
}

// 浏览器支持的录音格式不一样：Chrome/Edge 走 webm+opus，Safari 只有 mp4。
// 传空字符串让浏览器自己挑，比硬写一个不支持的格式安全。
function pickMime() {
  const want = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
  if (!window.MediaRecorder || !MediaRecorder.isTypeSupported) return '';
  return want.find((t) => MediaRecorder.isTypeSupported(t)) || '';
}

// 录音是**追加**而不是替换：一句没说完可以再录一次补上，
// 也可以先打几个字再补说。空格接缝处理掉重复空白。
const joinSpeech = (a, b) => {
  a = (a || '').replace(/\s+$/, '');
  b = (b || '').replace(/^\s+/, '');
  if (!a) return b;
  if (!b) return a;
  return a + ' ' + b;
};

function setupMic(btn) {
  const field = btn.closest('.field');
  const target = $(btn.dataset.mic);
  const lang = btn.dataset.lang || 'auto';

  // 实时字幕单独一行，不写进输入框。浏览器自带识别只能设一种语言，
  // 中英混着说必然出错；把不准的文字填进输入框会让人误当成结果。
  const cap = document.createElement('div');
  cap.className = 'live-cap';
  cap.innerHTML = '<b></b><span></span><em></em>';
  const capTag = cap.querySelector('b');
  const capText = cap.querySelector('span');
  const capHint = cap.querySelector('em');
  (field.closest('.inrow') || field).after(cap);
  const wave = $('[data-wave]', field);
  for (let i = 0; i < BARS; i++) wave.appendChild(document.createElement('i'));
  const bars = $$('i', wave);

  const draw = (values) => bars.forEach((b, i) => {
    const v = values[i] ?? 0;
    b.style.height = Math.max(3, v) + 'px';
    b.style.background = v > 17 ? 'var(--accent-hi)' : v > 9 ? 'var(--accent)' : 'var(--accent-dim)';
  });

  let on = false, raf = null, media = null, ctx = null, rec = null, chunks = [];
  let sr = null, live = '', base = '';

  const recovery = document.createElement('div');
  recovery.className = 'voice-recovery';
  recovery.hidden = true;
  recovery.innerHTML = `<span role="status"></span><audio controls preload="none"></audio>
    <button type="button" class="pill acc" data-tip="将这段录音重新交给本机 Whisper，无需再录">重新转写</button>
    <button type="button" class="pill" data-tip="清除临时录音，保留输入框中的文字">关闭</button>`;
  cap.after(recovery);
  const player = $('audio', recovery);
  const [retry, discard] = $$('button', recovery);
  let clip, draft, started, tick;
  function clearClip() {
    player.pause();
    if (player.src) URL.revokeObjectURL(player.src);
    player.removeAttribute('src');
    clip = null;
    draft = null;
    recovery.hidden = true;
  }
  function failed(reason) {
    if (live && target.value === base && draft == null) {
      draft = target.value = joinSpeech(base, live);
      target.dispatchEvent(new Event('input'));
    }
    $('span', recovery).textContent = reason + (draft ? ' 已保留粗略字幕。' : '');
    retry.hidden = player.hidden = !clip;
    if (clip && !player.src) player.src = URL.createObjectURL(clip);
    recovery.hidden = false;
  }
  discard.onclick = () => { discard.blur(); clearClip(); };
  retry.onclick = () => { retry.blur(); transcribe(); };

  async function transcribe() {
    player.pause();
    recovery.hidden = true;
    btn.disabled = true;
    btn.classList.add('busy');
    cap.classList.add('on', 'busy');
    capTag.textContent = '转写中';
    capText.textContent = live || '正在用本地模型识别…';
    capHint.textContent = '';
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 120000);
    try {
      const form = new FormData();
      form.append('audio', clip, 'rec.' + (clip.type.includes('mp4') ? 'mp4' : clip.type.includes('ogg') ? 'ogg' : 'webm'));
      form.append('lang', lang);
      const response = await fetch('/api/transcribe', {method:'POST',body:form,signal:controller.signal});
      const r = await response.json();
      if (!r.ok || !r.text?.trim()) return failed(r.msg || '没有识别到文字，请回放检查录音。');
      target.value = joinSpeech(target.value === draft ? base : target.value, r.text);
      target.dispatchEvent(new Event('input'));
      target.focus();
      target.setSelectionRange(target.value.length, target.value.length);
      clearClip();
    } catch {
      failed(controller.signal.aborted ? '转写超时，可以重试。' : '无法完成转写，请检查本机服务。');
    } finally {
      clearTimeout(timeout);
      btn.classList.remove('busy');
      btn.disabled = false;
      cap.classList.remove('on', 'busy');
    }
  }

  async function start() {
    try {
      btn.disabled = true;
      media = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      btn.disabled = false;
      failed('无法使用麦克风，请检查系统隐私权限。');
      return;
    }
    
    btn.disabled = false;
    clearClip();
    live = '';
    on = true;
    field.classList.add('recording');

    // 波形和录音共用同一路音频流
    try {
      ctx = new (window.AudioContext || window.webkitAudioContext)();
      const an = ctx.createAnalyser();
      an.fftSize = 64;
      ctx.createMediaStreamSource(media).connect(an);
      const data = new Uint8Array(an.frequencyBinCount);
      const loop = () => {
        an.getByteFrequencyData(data);
        draw([...data].slice(0, BARS).map((v) => (v / 255) * 26));
        raf = requestAnimationFrame(loop);
      };
      loop();
    } catch (err) { /* 波形画不出来不影响录音 */ }

    chunks = [];
    const mime = pickMime();
    try {
      rec = new MediaRecorder(media, mime ? { mimeType: mime } : undefined);
      rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
      rec.start();
    } catch {
      on = false;
      releaseMic();
      return failed('此设备无法启动录音，请检查音频设备或更新浏览器组件。');
    }
    started = Date.now();
    tick = setInterval(() => {
      capHint.textContent = Math.floor((Date.now()-started)/1000) + ' 秒 · 再点麦克风结束并转写';
    }, 1000);

    // 记住开录前已有的内容 —— 不清空，方便分几次说完
    base = target.value;
    live = '';
    const offline = deviceOnly();
    capTag.textContent = offline ? '本地录音' : '实时·粗略';
    capText.textContent = '听着…';
    // 明确告诉用户：不点第二次不会开始转写。不然容易以为说完就完了
    capHint.textContent = '再点一次麦克风 → 结束并开始转写';
    cap.classList.remove('busy');
    cap.classList.add('on');
    sr = offline ? null : startLiveCaption(lang, (text) => {
      live = text;
      if (on) capText.textContent = text || '听着…';
    });
  }

  function releaseMic() {
    clearInterval(tick);
    if (raf) cancelAnimationFrame(raf);
    media?.getTracks().forEach(t => t.stop());
    ctx?.close();
    media = ctx = rec = raf = null;
    chunks = [];
    field.classList.remove('recording');
    cap.classList.remove('on','busy');
    draw(new Array(BARS).fill(0));
  }

  async function stop() {
    on = false;
    btn.disabled = true;
    clearInterval(tick);
    if (sr) { try { sr.stop(); } catch {} sr = null; }
    // 等待最后一个音频块落入缓冲区，再释放麦克风。
    try {
      const recorder = rec;
      await new Promise((done, reject) => {
        if (recorder.state === 'inactive') return done();
        const timer = setTimeout(reject, 5000);
        recorder.onstop = () => { clearTimeout(timer); done(); };
        recorder.stop();
      });
      clip = new Blob(chunks, {type:recorder.mimeType || 'audio/webm'});
    } catch {
      clip = null;
    } finally {
      releaseMic();
      btn.disabled = false;
    }
    if (!clip?.size) {
      clip = null;
      return failed('没有收到音频，请重新录制。');
    }
    return transcribe();
  }

  btn.addEventListener('click', () => {
    if (on) return stop();
    if (!voiceReady) return enableVoice();
    return start();
  });
}

function sysbar(html, warn) {
  const bar = $('#sysbar');
  bar.innerHTML = html || '';
  bar.classList.toggle('on', !!html);
  bar.classList.toggle('warn', !!warn);
}

$$('.mic-btn').forEach(setupMic);

/* ==================== 单词 ====================
   主次：查词是主角，生词本是收起的抽屉，进来不自动选词。 */

// 熟练度：没做过测验的词是 null，要显示"未测过"而不是 0 分
const dots = (n) => n === null || n === undefined
  ? '<span style="color:var(--text-5);font-size:11px">未测</span>'
  : `<span style="color:var(--accent)">${'●'.repeat(Math.round(n))}</span>` +
    `<span style="color:var(--text-5)">${'○'.repeat(Math.max(0, 5 - Math.round(n)))}</span>`;

let wordState = { word: '', body: '' };

function wordSetStage(n) {
  $('#w-stage').dataset.stage = String(n);
}

function collapseWordRounds() {
  $$('#w-thread .round').forEach((r) => r.classList.remove('open'));
}

/* 往线索里流一条 round。解析和追问走同一条路 ——
   所以追问进来时，前面那大段解析会自动收起，屏幕上只留当前在看的。 */
async function streamRound(title, url, body) {
  const round = addRound(title, '#w-thread');
  const md = $('.md', round);
  let raw = '', origin = '';
  md.classList.add('caret');
  let error;
  await stream(url, body, (m) => {
    if (m.source) origin = m.source;
    if (m.delta) { raw += m.delta; md.textContent = raw; }
    if (m.warn || m.error) error = m.warn || m.error;
  });
  md.classList.remove('caret');
  if (raw.trim()) md.innerHTML = mdToHtml(raw);
  stamp(md.parentElement, origin);
  if (error || !raw.trim()) {
    md.append(document.createTextNode(error || '未收到回答，请重试'));
    return '';
  }
  wordState.messages.push({role:'user',content:body.question || body.word}, {role:'assistant',content:raw,source:origin});
  return raw;
}

async function analyzeWord(word) {
  wordState = { word, body: '', messages: [] };
  wordSetStage(2);
  $('#w-word').textContent = word;
  $('#w-badge').textContent = '';
  $('#w-stars').textContent = '';
  $('#w-thread').innerHTML = '';
  $('#w-saved').innerHTML = '';
  $('.wcard').classList.remove('ready');
  $('.wcard').classList.remove('savable');
  $('#w-next').classList.remove('pulse');
  $('#w-save-note').textContent = '存入生词本';
  $('#w-save-note').disabled = false;
  wordMsg('');

  // 先把词读出来 —— 查词的第一件事是知道它怎么念。
  // 跟解析并行，不用等文字流完（点"查询"本身就是用户手势，不会被浏览器拦）
  speak($('#w-word'), word, $('#w-play'));

  wordState.body = await streamRound('词条解析', '/api/word/analyze', { word });
  if (!wordState.body) { $('#w-add').value = word; return; }
  updateRecents(word);
  layoutEntry($('#w-thread .md'));
  const st = (wordState.body.match(/★+☆*/) || [''])[0];   // 星级拎到卡头上，别埋在正文里
  $('#w-stars').textContent = st;
  $('.wcard').classList.add('ready');
  $('.wcard').classList.add('savable');   // 新解析出来的内容还没存过
}

function wordMsg(text) {
  const box = $('#w-msg');
  box.textContent = text;
  if (text) setTimeout(() => { if (box.textContent === text) box.textContent = ''; }, 4000);
}

bindSend('#w-add', '#w-go', analyzeWord);

$('#w-play').addEventListener('click', (e) =>
  speak($('#w-word'), wordState.word, e.currentTarget));

$('#w-cam').addEventListener('click', () => window.open(
  'https://dictionary.cambridge.org/dictionary/english-chinese-simplified/' +
  encodeURIComponent(wordState.word), '_blank'));

$('#w-next').addEventListener('click', () => {
  stopSpeech();
  $('#w-more').value = '';
  wordSetStage(1);
  $('#w-next').classList.remove('pulse');
  window.scrollTo({top:0});
  $('#w-add').value = '';
  $('#w-add').focus();
});

bindSend('#w-more', '#w-more-send', async (question) => {
  if (!await streamRound(question, '/api/word/followup', { question, word: wordState.word })) {
    $('#w-more').value = question;
    return;
  }
  $('#w-save-note').disabled = false;
  $('#w-save-note').textContent = '更新生词笔记';
  // 追问出了新东西，这才值得存 —— 没追问过的已存笔记不该出现「总结」按钮
  $('.wcard').classList.add('savable');
});

$('#w-save-note').addEventListener('click', async (e) => {
  const btn = e.target;
  const label = btn.textContent;
  btn.textContent = '正在总结…';
  btn.disabled = true;
  const r = await saveRound(btn, '/api/word/save-note', { word: wordState.word });
  if (!r.ok) {
    btn.textContent = label;
    btn.disabled = false;
    wordMsg(r.msg || '保存失败');
    return;
  }
  btn.textContent = '✓ 已存入生词本';
  collapseWordRounds();          // 存完了，前面的讨论过程收起来，留总结当结论
  $('#w-saved').innerHTML =
    `<div class="card slide-up" style="margin-top:12px">
       <div class="label acc">${r.summarized ? '存进生词本的总结' : '存进生词本的内容'}</div>
       <div class="md"></div>
     </div>`;
  $('#w-saved .md').innerHTML = mdToHtml(r.note || '');
  stamp($('#w-saved .md'), r.source);
  afterWordSaved();
  // 这一轮到此为止，把"查下一个词"点亮，明确告诉用户下一步在哪
  $('#w-next').classList.add('pulse');
});

function afterWordSaved() {
  refreshTotal();
  refreshWordCount();
  closeWordBook();                    // 生词本内容变了，下次展开重新取
}

/* ========== 生词本：可横滑的卡片牌组 ========== */

// 从笔记里抽一句中文释义当卡片摘要。
// 必须先剥掉 markdown 标记再匹配 —— 模型写的是 `**释义**：喧闹的`，
// 中间那两个星号会把 /释义[:：]/ 挡住。
function glossOf(md) {
  const plain = (md || '').replace(/[*`_]/g, '');
  const m = plain.match(/(?:中文释义|中文|释义)\s*[:：]\s*([^\n]+)/);
  let text = m ? m[1] : '';
  if (!text) {
    const lines = plain.split('\n')
      .map((l) => l.replace(/^[-•\d.、\s]+/, '').trim())
      .filter(Boolean);
    // 跳过"词头 + 词性"那种纯英文行，它不是释义
    text = lines.find((l) => l.length > 6 && /[\u4e00-\u9fa5]/.test(l)) || lines[0] || '';
  }
  // 统一清理：
  // - 开头的项目符号（模型会用 -、•、–，还可能夹窄空格 \u202f）
  //   注意「**释义**：」后面常紧跟换行，上面那个 \s* 会跨过换行把 "- " 一起抓进来
  // - 英文括注和例句/搭配/辨析，卡片上只放第一句中文释义
  text = text
    .replace(/^[\s\u00a0\u202f\-–—•·>]+/, '')
    .split(/例句|Example|English|常见搭配|搭配|辨析|同义词|用法/)[0]
    .split(/[(（]/)[0]
    .split('。')[0]
    .trim();
  return text.slice(0, 56) || '（还没有笔记）';
}

/* 卡片正面用的纯文本：剥掉 markdown 标记。
   直接 esc() 会把 ** 和 # 原样露出来，渲染成 HTML 又不适合只放一两行的正面。 */
function plainText(md) {
  return (md || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[*`_>#|]/g, '')
    .replace(/\[(.*?)\]\(.*?\)/g, '$1')
    .replace(/\s*\n\s*/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/* 笔记正文里挑一行当标题：跳过「【原句】」这类纯格式标记行 */
function noteTitle(text) {
  const lines = (text || '').split('\n').map((l) => plainText(l)).filter(Boolean);
  return lines.find((l) => !/^【.*】$/.test(l) && l.length > 2) || lines[0] || '（无内容）';
}

/* 摘要要跳过已经当标题用掉的那句，否则卡片上同一句话出现两遍 */
function noteGloss(text, limit = 100) {
  const title = noteTitle(text);
  const full = plainText(text);
  const at = full.indexOf(title);
  const rest = at >= 0 ? full.slice(at + title.length) : full;
  return rest.replace(/^[\s，。、：:]+/, '').slice(0, limit);
}

const deckStars = (s) => s
  ? `<span class="stars">${esc(s)}</span>`
  : '<span class="stars" style="color:var(--text-5)" title="解析里没给星级">—</span>';

/* ========== 层叠轮播（coverflow）通用组件 ==========
   生词本和练习记录都用它。抽出来是因为手势那部分（连续位移、吸附、
   键盘、圆点、提拉展开、容器高度跟随）有一百多行，两份重复维护迟早走偏。

   调用方只提供 tile(item) 返回卡片内部 HTML，以及 onAction 处理
   卡片里 [data-act] 按钮的点击。 */

let activeDeck = null;     // 当前开着的那个轮播，键盘翻页要知道操作谁

function mountCoverflow(opts) {
  const { deck, pager, foot, posEl, dotBox, prev, next, items, tile, onAction } = opts;

  pager.hidden = !items.length;
  foot.hidden = !items.length;
  if (!items.length) {
    deck.innerHTML = `<div class="hint" style="padding:10px 2px">${esc(opts.emptyText || '还是空的')}</div>`;
    return;
  }

  let index = 0;
  deck.innerHTML = items.map((it) => `
    <div class="wslide"><div class="wbig">${tile(it)}</div></div>`).join('');
  const slides = $$('.wslide', deck);
  dotBox.innerHTML = items.map(() => '<i></i>').join('');

  function fitHeight() {
    const cur = slides[index];
    if (cur) deck.style.height = cur.querySelector('.wbig').offsetHeight + 16 + 'px';
  }

  // center 可以是小数 —— 滑动过程中按连续位置摆位，停手后才吸附到整数
  function layout(center = index) {
    slides.forEach((sl, i) => {
      const d = i - center;
      const ad = Math.abs(d);
      // 衰减刻意温和：侧卡要清楚可见，不是快消失的影子
      sl.style.transform =
        `translateX(-50%) translateX(${d * 47}%) scale(${Math.max(0.78, 1 - ad * 0.1)})`;
      sl.style.opacity = ad > 2 ? 0 : String(Math.max(0, 1 - ad * 0.22));
      sl.style.zIndex = String(50 - Math.round(ad));
      sl.style.pointerEvents = ad > 2 ? 'none' : 'auto';
      sl.classList.toggle('active', ad < 0.5);
      if (ad >= 0.5) sl.classList.remove('up');     // 翻走的那张自动收起
    });
    posEl.textContent = `${Math.round(center) + 1} / ${items.length}`;
    $$('i', dotBox).forEach((d, k) => d.classList.toggle('on', k === Math.round(center)));
    prev.disabled = index <= 0;
    next.disabled = index >= items.length - 1;
    fitHeight();
  }

  const go = (k) => {
    index = Math.max(0, Math.min(items.length - 1, k));
    pos = index;
    slides.forEach((sl) => { sl.style.transition = ''; });
    layout();
  };

  const resize = new ResizeObserver(fitHeight);
  slides.forEach((slide, i) => {
    resize.observe($('.wbig', slide));
    $('.wbig', slide).addEventListener('click', (e) => {
      const act = e.target.closest('[data-act]');
      if (act) { onAction(act.dataset.act, items[i], slide, act); return; }
      if (i !== index) { go(i); return; }          // 点两侧的卡片 = 翻到它
      slide.classList.toggle('up');                // 点中间那张 = 往上提拉展开
      setTimeout(fitHeight, 30);
      setTimeout(fitHeight, 430);
    });
  });

  const nav = (fn) => (e) => { e.currentTarget.blur(); fn(); };
  prev.onclick = nav(() => go(index - 1));
  next.onclick = nav(() => go(index + 1));
  $$('i', dotBox).forEach((d, k) => d.addEventListener('click', nav(() => go(k))));

  /* 翻页手势：按位移连续响应 + 停手吸附，不去划分"一次手势"。
     wheel 事件流里没有可靠的手势边界 —— 加锁的写法要么一滑飞过好几张
     （惯性尾巴攒够阈值又翻），要么锁不放（靠事件间隔判断结束，
     而触控板松手后还在持续发惯性事件，那个间隔等不到）。 */
  const PX_PER_CARD = 220;     // 实测标定：轻扫≈1张，重扫≈3张，连滑两次≈2张
  let pos = index, snapTimer = null;
  deck.onwheel = (e) => {
    if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;   // 纵向滚动交给页面
    e.preventDefault();
    const step = Math.max(-60, Math.min(60, e.deltaX)) / PX_PER_CARD;  // 上限防偶发巨大 delta
    pos = Math.max(0, Math.min(items.length - 1, pos + step));
    slides.forEach((sl) => { sl.style.transition = 'none'; });
    layout(pos);
    clearTimeout(snapTimer);
    snapTimer = setTimeout(() => {
      slides.forEach((sl) => { sl.style.transition = ''; });
      index = Math.round(pos);
      pos = index;
      layout();
    }, 90);
  };

  activeDeck = { go, get index() { return index; }, count: items.length };
  layout();
  setTimeout(fitHeight, 60);      // markdown 渲染完再量一次，高度才准
  return { go, reload: opts.reload };
}

// 键盘翻页统一走这里，两个轮播共用。焦点在输入框里时不抢键。
document.addEventListener('keydown', (e) => {
  if (!activeDeck) return;
  if (/^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName)) return;
  if (e.key === 'ArrowLeft') { e.preventDefault(); activeDeck.go(activeDeck.index - 1); }
  if (e.key === 'ArrowRight') { e.preventDefault(); activeDeck.go(activeDeck.index + 1); }
});

/* ========== 出题测一测 ==========
   状态（第几题、错几次、完整记录）全在后端，前端只负责显示和提交。
   答案要点后端不发过来 —— 发了的话在开发者工具里就能看到答案。 */

const QTYPE = { fill_blank: '填空', translation: '中译英' };

function showQuestion(q) {
  $('#q-pos').textContent = `第 ${q.index} / ${q.total} 题`;
  $('#q-type').textContent = QTYPE[q.type] || q.type || '';
  $('#q-explain').textContent = q.explanation || '';
  $('#q-question').textContent = q.question || '';
  stamp($('#q-question'), q.source);
  $('#q-answer').value = '';
  $('#q-feedback').innerHTML = '';
  $('#q-tries').textContent = q.tries ? `这题已错 ${q.tries} / ${q.max_tries} 次` : '';
  $('#q-body').style.display = 'block';
  $('#q-submit').disabled = false;
  $('#q-skip').disabled = false;
  $('#q-answer').focus();
}

function showFeedback(r) {
  const label = { correct: '✓ 正确', close: '≈ 接近', wrong: '✗ 不对', skipped: '— 已跳过' }[r.result] || '';
  $('#q-feedback').innerHTML =
    `<div class="q-fb ${r.result}"><b>${label}</b><span>${esc(r.feedback || '')}` +
    (r.answer ? `<span class="ans">参考答案：${esc(r.answer)}</span>` : '') +
    `</span></div>`;
  stamp($('#q-feedback'), r.source);
}

async function startQuiz(word, btn) {
  const label = btn ? btn.textContent : '';
  if (btn) { btn.textContent = '正在出题…'; btn.disabled = true; }
  const r = await post('/api/word/quiz/start', { word });
  if (btn) { btn.textContent = label; btn.disabled = false; }
  if (!r.ok) { toast(r.msg || '出题失败'); return; }

  closeWordBook();
  $('#q-word').textContent = word;
  $('#q-result').innerHTML = '';
  $('#w-stage').dataset.stage = '3';
  showQuestion(r.q);
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

async function submitAnswer(answer) {
  $('#q-submit').disabled = $('#q-skip').disabled = true;
  const r = await post('/api/word/quiz/answer', { answer });
  if (!r.ok || r.result === 'retry' || r.retry) $('#q-skip').disabled = false;
  if (!r.ok || r.result === 'retry') {
    if (!$('#q-answer').value) $('#q-answer').value = answer;
    if (!r.ok) { toast(r.msg || '提交失败'); $('#q-submit').disabled = false; return; }
  }

  if (r.result === 'retry') {          // 批改抽风，不判死，让用户再提交一次
    $('#q-tries').textContent = r.feedback;
    $('#q-submit').disabled = false;
    return;
  }
  showFeedback(r);

  if (r.retry) {                       // 答错但还有机会，留在这题
    $('#q-tries').textContent = `这题已错 ${r.tries} / ${r.max_tries} 次，再试一次`;
    $('#q-answer').value = '';
    $('#q-answer').focus();
    $('#q-submit').disabled = false;
    return;
  }
  // 过了这题：停一下让用户看清反馈，再进下一题
  await new Promise(resolve => setTimeout(resolve, 1600));
  if (r.done) await finishQuiz(); else showQuestion(r.q);
}

bindSend('#q-answer', '#q-submit', submitAnswer);

$('#q-skip').addEventListener('click', async () => {
  $('#q-submit').disabled = $('#q-skip').disabled = true;
  const r = await post('/api/word/quiz/skip', {});
  if (!r.ok) { $('#q-submit').disabled = $('#q-skip').disabled = false; toast(r.msg || '跳过失败'); return; }
  showFeedback(r);
  setTimeout(() => (r.done ? finishQuiz() : showQuestion(r.q)), 1400);
});

async function finishQuiz() {
  $('#q-body').style.display = 'none';
  $('#q-result').innerHTML = '<div class="card md caret">正在评估这次测验…</div>';
  const r = await post('/api/word/quiz/finish', {});
  if (!r.ok) {
    $('#q-result').innerHTML = `<div class="card">${esc(r.msg || '评估失败')}
      <button class="pill" data-tip="使用本轮已保存的作答重新评分，无需重新答题">重新评估</button></div>`;
    $('#q-result button').onclick = finishQuiz;
    return;
  }
  $('#q-result').innerHTML = `
    <div class="q-done">
      <div class="q-score">
        <span class="num">${r.proficiency}</span><span class="of">/ 5</span>
        <span class="prof">${dots(r.proficiency)}</span>
      </div>
      <div class="label acc">这次暴露的问题</div>
      <div class="card md">${mdToHtml(r.issue || '')}</div>
      <div class="row" style="margin-top:14px">
        <button class="pill acc" data-q="again" data-tip="重新生成一组题目">再测一次</button>
        <button class="pill" data-q="back" data-tip="回到当前词条">回到单词卡</button>
      </div>
    </div>`;
  stamp($('#q-result'), r.source);
  $('[data-q=again]', $('#q-result')).addEventListener('click', () => startQuiz(r.word, null));
  $('[data-q=back]', $('#q-result')).addEventListener('click', quitQuiz);
  refreshWordCount();
}

function quitQuiz() {
  $('#w-stage').dataset.stage = wordState.word ? '2' : '1';
  $('#q-result').innerHTML = '';
  $('#q-body').style.display = 'block';
}
$('#q-quit').addEventListener('click', quitQuiz);

/* ========== 生词本 ========== */
async function loadWordBook() {
  const list = await archiveList('/api/words');
  mountCoverflow({
    deck: $('#w-deck'), pager: $('#w-pager'), foot: $('#w-foot'),
    posEl: $('#w-pos'), dotBox: $('#w-dots'),
    prev: $('#w-prev'), next: $('#w-next-card'),
    items: list,
    emptyText: '生词本还是空的，查个词存进来吧',
    tile: (w) => `
      <div class="wbig-top">
        ${deckStars(w.stars)}
        <span class="wbig-prof" title="${w.proficiency == null ? '还没测过' : '熟练度 ' + w.proficiency + '/5'}">${dots(w.proficiency)}</span>
      </div>
      <div class="wbig-word en">${esc(w.word)}</div>
      <div class="wbig-gloss">${esc(glossOf(w.usage))}</div>
      <div class="wbig-foot">
        <span>存于 ${esc(w.time || '未知')}</span>
        <span class="chev">⌄</span>
      </div>
      <div class="wbig-detail"><div class="wbig-detail-inner">
        <div class="card md">${mdToHtml(w.usage || '（这个词还没有笔记）')}</div>
        <div class="row" style="margin-top:12px">
          <button class="pill acc" data-act="review" data-tip="重新打开笔记并继续讨论">追问这个词</button>
          <button class="pill" data-act="test" data-tip="根据生词笔记出题，完成后更新熟练度">出题测一测</button>
          <button class="pill" data-act="del" data-tip="删除这条记录，误删可撤销" style="margin-left:auto;background:#5a2523;color:#f0c9c6">删除</button>
        </div>
      </div></div>`,
    onAction: async (act, w, slide, btn) => {
      if (act === 'review') return showSavedWord(w.word);
      if (act === 'test') return startQuiz(w.word, btn);
      // 删除藏在提拉展开后的动作里 —— 必须先点开看清是哪个词才能删
      const r = await post('/api/archive/delete', { kind: 'word', id: w.id });
      if (!r.ok) { toast(r.msg || '删除失败'); return; }
      toast(`已删除「${w.word}」`, '撤销', async () => {
        const u = await post('/api/archive/undo', {});
        if (u.ok) { await loadWordBook(); refreshWordCount(); } else toast(u.msg || '撤销失败');
      });
      await loadWordBook();
      refreshWordCount();
    },
  });
}

/* ========== 练习记录：跟生词本同一套轮播 ========== */
async function loadPracticeBook() {
  // 全部显示。之前只取 3 条是照搬终端版 /doc 的做法，不是资源考虑；
  // 做成幻灯片之后没有只给 3 条的理由了。
  const items = await archiveList('/api/archive?filter=draft');
  mountCoverflow({
    deck: $('#p-deck'), pager: $('#p-pager'), foot: $('#p-foot'),
    posEl: $('#p-pos'), dotBox: $('#p-dots'),
    prev: $('#p-prev'), next: $('#p-next-card'),
    items,
    emptyText: '还没有练习记录，改一句存进来吧',
    tile: (it) => `
      <div class="wbig-top">
        <span class="wbig-badge">${esc(it.when)}</span>
        ${it.note ? '<span class="wbig-prof" title="有分析笔记">📝</span>' : ''}
      </div>
      ${it.old ? `<div class="wbig-old en">${esc(it.old)}</div>` : ''}
      <div class="wbig-new en">${esc(it.title || '')}</div>
      <div class="wbig-foot">
        <span>${it.note ? '点开看分析笔记' : '点开看详情'}</span>
        <span class="chev">⌄</span>
      </div>
      <div class="wbig-detail"><div class="wbig-detail-inner">
        ${it.old ? `<div class="label">你说的</div><div class="en" style="color:var(--text-3);margin-bottom:10px">${esc(it.old)}</div>` : ''}
        ${it.minimal ? `<div class="label">最小修改</div><div class="en">${esc(it.minimal)}</div>` : ''}
        <div class="label acc">${esc(it.scene || '地道版')}</div>
        <div class="en" style="margin-bottom:12px">${esc(it.title || '')}</div>
        ${it.note ? `<div class="card md">${mdToHtml(it.note)}</div>` : '<div class="hint">这条没有分析笔记</div>'}
        <div class="row" style="margin-top:12px">
          <button class="pill" data-act="play" data-tip="播放这条记录的地道表达">▶ 朗读地道版</button>
          <button class="pill" data-act="del" data-tip="删除这条记录，误删可撤销" style="margin-left:auto;background:#5a2523;color:#f0c9c6">删除</button>
        </div>
      </div></div>`,
    onAction: async (act, it, slide, btn) => {
      if (act === 'play') {
        const el = $('.wbig-new', slide);
        return speak(el, it.title || '', btn);
      }
      const r = await post('/api/archive/delete', { kind: 'draft', id: it.id });
      if (!r.ok) { toast(r.msg || '删除失败'); return; }
      toast('已删除这条记录', '撤销', async () => {
        const u = await post('/api/archive/undo', {});
        if (u.ok) { await loadPracticeBook(); refreshPracticeCount(); } else toast(u.msg || '撤销失败');
      });
      await loadPracticeBook();
      refreshPracticeCount();
    },
  });
}

function closeWordBook() {
  $('#w-deck').innerHTML = '';
  $('#w-pager').hidden = true;
  $('#w-foot').hidden = true;
  $('#w-section').classList.remove('open');
  activeDeck = null;                 // 关了就别再吃键盘方向键
}

$('#w-book').addEventListener('click', (e) => {
  // 点完立刻失焦。不然按方向键翻页时 Chrome 会给这个还留着焦点的按钮
  // 画上 focus-visible 焦点框，看起来像"我的生词本被选中了"
  e.currentTarget.blur();
  if ($('#w-section').classList.contains('open')) { closeWordBook(); return; }
  $('#w-section').classList.add('open');
  loadWordBook();
});

/* 复习：把已存的笔记放到主区，可以接着追问 */
async function showSavedWord(word) {
  // 走 POST /api/word/open：它会把这个词的笔记塞进服务端 thread 当上下文。
  // 不换上下文的话，追问会在上一个查过的词的语境里作答。
  const d = await post('/api/word/open', { word });
  if (!d.ok) { wordMsg(d.msg || '读取失败'); return; }
  wordState = { word: d.word, body: d.usage || '', messages:[
    {role:'user', content:d.word}, {role:'assistant',content:d.usage || ''}
  ] };
  wordSetStage(2);
  $('#w-word').textContent = d.word;
  $('#w-stars').textContent = d.stars || (d.usage || '').match(/★+☆*/)?.[0] || '';
  $('#w-badge').textContent =
    `存于 ${d.time || '未知时间'}${d.proficiency != null ? ` · 熟练度 ${d.proficiency}/5` : ' · 还没测过'}`;
  $('#w-thread').innerHTML = '';
  $('#w-saved').innerHTML = '';
  $('#w-next').classList.remove('pulse');
  // 已存的笔记也放进线索里当第一条，这样追问时它会自动收起
  const round = addRound('已存的笔记', '#w-thread');
  $('.md', round).innerHTML = mdToHtml(d.usage || '');
  layoutEntry($('.md', round));
  // 只给追问，不给「总结」—— 这条笔记已经在生词本里了，没有新东西可存。
  // 等真的追问出新内容，savable 才加上（见 bindSend('#w-more') 那里）
  $('.wcard').classList.add('ready');
  $('.wcard').classList.remove('savable');
  $('#w-save-note').textContent = '存入生词本';
  $('#w-save-note').disabled = false;
  closeWordBook();
  window.scrollTo({ top: 0, behavior: 'smooth' });
  return true;
}

async function refreshWordCount() {
  const list = await archiveList('/api/words');
  $('#w-count').textContent = list.length ? `${list.length} 个词` : '还是空的';
}

/* ==================== 长难句 ==================== */
let parseState = { sentence: '' };

function parseMsg(t) {
  const b = $('#s-msg');
  b.textContent = t;
  if (t) setTimeout(() => { if (b.textContent === t) b.textContent = ''; }, 4000);
}

async function analyzeSentence(sentence) {
  parseState.sentence = sentence;
  $('#s-stage').dataset.stage = '2';
  $('#s-sentence').textContent = sentence;
  $('#s-thread').innerHTML = '';
  $('#s-saved').innerHTML = '';
  $('#s-save').textContent = '存为复习笔记';
  $('#s-save').disabled = true;
  $('#s-more-send').disabled = true;
  $('#s-next').classList.remove('pulse');
  parseMsg('');

  const round = addRound('结构解析', '#s-thread');
  const md = $('.md', round);
  let raw = '', origin = '';
  md.classList.add('caret');
  let interrupted = false;
  await stream('/api/parse/analyze', { sentence }, (m) => {
    if (m.source) origin = m.source;
    if (m.delta) { raw += m.delta; md.textContent = raw; }
    if (m.warn || m.error) { interrupted = true; parseMsg(m.warn || m.error); }
  });
  md.classList.remove('caret');
  if (raw.trim()) md.innerHTML = mdToHtml(raw);
  stamp(md.parentElement, origin);
  $('#s-save').disabled = $('#s-more-send').disabled = interrupted || !raw.trim();
  if (interrupted || !raw.trim()) {
    $('#s-input').value = sentence;
    const retry = document.createElement('button');
    retry.textContent = '重新分析';
    retry.dataset.tip = '保留原句，再次请求完整分析';
    retry.className = 'pill';
    retry.onclick = () => { $('#s-input').value = sentence; $('#s-go').click(); };
    md.append(retry);
  }
}

bindSend('#s-input', '#s-go', analyzeSentence);

$('#s-play').addEventListener('click', (e) =>
  speak($('#s-sentence'), parseState.sentence, e.currentTarget));

// 追问不能复用 analyzeSentence —— 那会把标题栏的原句换成问题本身
bindSend('#s-more', '#s-more-send', async (question) => {
  const round = addRound(question, '#s-thread');
  const md = $('.md', round);
  let raw = '', origin = '';
  md.classList.add('caret');
  let interrupted = false;
  await stream('/api/parse/followup', { question }, (m) => {
    if (m.source) origin = m.source;
    if (m.delta) { raw += m.delta; md.textContent = raw; }
    if (m.warn || m.error) { interrupted = true; parseMsg(m.warn || m.error); }
  });
  md.classList.remove('caret');
  if (interrupted || !raw.trim()) {
    if (!$('#s-more').value) $('#s-more').value = question;
    return;
  }
  if (raw.trim()) {
    md.innerHTML = mdToHtml(raw);
    stamp(md.parentElement, origin);
    $('#s-save').textContent = '存为复习笔记';
    $('#s-save').disabled = false;
  }
});

$('#s-save').addEventListener('click', async (e) => {
  const btn = e.target, label = btn.textContent;
  btn.textContent = '正在总结…';
  btn.disabled = true;
  const r = await saveRound(btn, '/api/parse/save', {});
  if (!r.ok) { btn.textContent = label; btn.disabled = false; parseMsg(r.msg || '保存失败'); return; }
  btn.textContent = '✓ 已存成笔记';
  $$('#s-thread .round').forEach((x) => x.classList.remove('open'));   // 过程收起，留总结
  $('#s-saved').innerHTML =
    `<div class="card slide-up" style="margin-top:12px">
       <div class="label acc">存下的复习笔记</div><div class="md"></div>
     </div>`;
  $('#s-saved .md').innerHTML = mdToHtml(r.note || '');
  stamp($('#s-saved .md'), r.source);
  $('#s-next').classList.add('pulse');
  refreshTotal();
  refreshParseCount();
  $('#s-deck').innerHTML = '';
  $('#s-pager').hidden = true;
  $('#s-foot').hidden = true;
  $('#s-section').classList.remove('open');
});

$('#s-next').addEventListener('click', () => {
  stopSpeech();
  $('#s-more').value = '';
  $('#s-stage').dataset.stage = '1';
  $('#s-next').classList.remove('pulse');
  $('#s-input').value = '';
  $('#s-input').focus();
});

$('#s-review').addEventListener('click', async (e) => {
  const btn = e.target;
  btn.disabled = true;
  $('#s-report').innerHTML = '<div class="card md caret"></div>';
  const md = $('#s-report .md');
  let raw = '', origin = '';
  let error;
  await stream('/api/parse/review', {}, (m) => {
    if (m.source) origin = m.source;
    if (m.delta) { raw += m.delta; md.textContent = raw; }
    if (m.error || m.warn) error = m.error || m.warn;
  });
  md.classList.remove('caret');
  if (raw.trim()) md.innerHTML = mdToHtml(raw);
  if (error) md.append(document.createTextNode(error));
  stamp(md.parentElement, origin);
  btn.disabled = false;
});

/* 过往笔记也走通用轮播，跟生词本、练习记录同一套交互 */
async function loadParseBook() {
  const items = await archiveList('/api/archive?filter=parse');
  mountCoverflow({
    deck: $('#s-deck'), pager: $('#s-pager'), foot: $('#s-foot'),
    posEl: $('#s-pos'), dotBox: $('#s-dots'),
    prev: $('#s-prev'), next: $('#s-next-card'),
    items,
    emptyText: '还没有笔记，分析一句存一条试试',
    tile: (it) => `
      <div class="wbig-top"><span class="wbig-badge">${esc(it.when)}</span></div>
      <div class="wbig-new en">${esc(noteTitle(it.full || (it.title || '') + '\n' + (it.body || '')))}</div>
      <div class="wbig-gloss">${esc(noteGloss(it.full || (it.title || '') + '\n' + (it.body || '')))}</div>
      <div class="wbig-foot"><span>点开看完整笔记</span><span class="chev">⌄</span></div>
      <div class="wbig-detail"><div class="wbig-detail-inner">
        <div class="card md">${mdToHtml(it.full || (it.title || '') + '\n\n' + (it.body || ''))}</div>
        <div class="row" style="margin-top:12px">
          <button class="pill" data-act="del" data-tip="删除这条记录，误删可撤销" style="margin-left:auto;background:#5a2523;color:#f0c9c6">删除</button>
        </div>
      </div></div>`,
    onAction: async (act, it) => {
      const r = await post('/api/archive/delete', { kind: 'parse', id: it.id });
      if (!r.ok) { toast(r.msg || '删除失败'); return; }
      toast('已删除这条笔记', '撤销', async () => {
        const u = await post('/api/archive/undo', {});
        if (u.ok) { await loadParseBook(); refreshParseCount(); } else toast(u.msg || '撤销失败');
      });
      await loadParseBook();
      refreshParseCount();
    },
  });
}

$('#s-book').addEventListener('click', (e) => {
  e.currentTarget.blur();
  const sec = $('#s-section');
  if (sec.classList.contains('open')) {
    sec.classList.remove('open');
    $('#s-deck').innerHTML = '';
    $('#s-pager').hidden = true;
    $('#s-foot').hidden = true;
    activeDeck = null;
    return;
  }
  sec.classList.add('open');
  loadParseBook();
});

async function refreshParseCount() {
  const items = await archiveList('/api/archive?filter=parse');
  $('#s-count').textContent = items.length ? `${items.length} 条` : '还是空的';
}

/* ==================== 英语答疑 ==================== */
async function loadChatBook() {
  const items = await archiveList('/api/archive?filter=chat');
  mountCoverflow({
    deck: $('#c-deck'), pager: $('#c-pager'), foot: $('#c-foot'),
    posEl: $('#c-pos'), dotBox: $('#c-dots'),
    prev: $('#c-prev'), next: $('#c-next-card'),
    items,
    emptyText: '还没有对话总结，聊完存一条试试',
    tile: (it) => `
      <div class="wbig-top"><span class="wbig-badge">${esc(it.when)}</span></div>
      <div class="wbig-gloss" style="font-size:14px;color:var(--text-2);-webkit-line-clamp:4">${esc(plainText(it.body).slice(0, 150))}</div>
      <div class="wbig-foot"><span>点开看完整总结</span><span class="chev">⌄</span></div>
      <div class="wbig-detail"><div class="wbig-detail-inner">
        <div class="card md">${mdToHtml(it.body || '')}</div>
        <div class="row" style="margin-top:12px">
          <button class="pill" data-act="del" data-tip="删除这条记录，误删可撤销" style="margin-left:auto;background:#5a2523;color:#f0c9c6">删除</button>
        </div>
      </div></div>`,
    onAction: async (act, it) => {
      const r = await post('/api/archive/delete', { kind: 'chat', id: it.id });
      if (!r.ok) { toast(r.msg || '删除失败'); return; }
      toast('已删除这条总结', '撤销', async () => {
        const u = await post('/api/archive/undo', {});
        if (u.ok) { await loadChatBook(); refreshChatCount(); } else toast(u.msg || '撤销失败');
      });
      await loadChatBook();
      refreshChatCount();
    },
  });
}

$('#c-book').addEventListener('click', (e) => {
  e.currentTarget.blur();
  const sec = $('#c-section');
  if (sec.classList.contains('open')) {
    sec.classList.remove('open');
    $('#c-deck').innerHTML = '';
    $('#c-pager').hidden = true;
    $('#c-foot').hidden = true;
    activeDeck = null;
    return;
  }
  sec.classList.add('open');
  loadChatBook();
});

async function refreshChatCount() {
  const items = await archiveList('/api/archive?filter=chat');
  $('#c-count').textContent = items.length ? `${items.length} 条` : '还是空的';
}

/* ==================== 档案卡片（练习页和档案页共用） ====================
   正文默认收起两行，够长的卡片整张可点展开。
   后端发的是全文，截断只发生在 CSS 层 —— 之前后端就截好了，
   前端连全文都拿不到，点开也只有节选。 */
const SWIPE_W = 84;        // 删除按钮的宽度，也是滑开的距离
let justDragged = false;   // 拖动过就不要触发"点击展开"

function renderCards(items, box, onChange) {
  box.innerHTML = items.map((it, i) => {
    const extra = it.full || it.note || it.body || '';
    const long = !!extra;
    const tips = [long ? '点击展开全文' : '', '左滑删除'].filter(Boolean).join(' · ');
    return `
    <div class="arc-wrap" style="animation-delay:${Math.min(i, 4) * 35}ms">
      <button data-tip="删除后可以撤销" class="arc-del" data-kind="${it.kind}" data-id="${it.id}">删除</button>
      <div class="arc-card ${it.kind === 'draft' ? 'draft-kind' : ''}${long ? ' expandable' : ''}"
           ${long ? 'data-exp' : ''} title="${tips}">
        <div class="arc-head">
          <span class="kind">${it.kindLabel}</span><span class="when">${esc(it.when)}</span>
          ${long ? '<span class="chev">⌄</span>' : ''}
        </div>
        ${it.old ? `<div class="arc-old en">${esc(it.old)}</div>` : ''}
        ${it.minimal ? `<div class="en">最小修改 · ${esc(it.minimal)}</div>` : ''}
        ${it.scene ? `<div class="label acc">${esc(it.scene)}</div>` : ''}
        ${previewMarkup(it)}
        ${extra ? `<div class="arc-body">${mdToHtml(extra)}</div>` : ''}
      </div>
    </div>`;
  }).join('');

  $$('.arc-wrap', box).forEach(enableSwipe);

  $$('[data-exp]', box).forEach((card) => card.addEventListener('click', (e) => {
    if (e.target.closest('a') || justDragged) return;     // 卡片里的链接照常跳转
    if (card.closest('.arc-wrap').classList.contains('open')) return;  // 露出删除时点击只用于收回
    card.classList.toggle('open');
  }));

  $$('.arc-del', box).forEach((btn) => btn.addEventListener('click', async (e) => {
    e.stopPropagation();
    const wrap = btn.closest('.arc-wrap');
    const r = await post('/api/archive/delete',
      { kind: btn.dataset.kind, id: Number(btn.dataset.id) });
    if (!r.ok) { toast(r.msg || '删除失败'); return; }
    wrap.style.height = wrap.offsetHeight + 'px';
    requestAnimationFrame(() => wrap.classList.add('removing'));
    setTimeout(() => wrap.remove(), 300);
    onChange();
    // 攒了很久的学习档案，误删不该没救
    toast('已删除', '撤销', async () => {
      const u = await post('/api/archive/undo', {});
      if (u.ok && onChange) onChange();
      else if (!u.ok) toast(u.msg || '撤销失败');
    });
  }));
}

/* 左滑露出删除。支持鼠标拖、触控板横滑、触屏滑动（pointer 事件统一处理）。 */
function enableSwipe(wrap) {
  const card = $('.arc-card', wrap);
  let startX = 0, dragging = false, moved = 0;

  const finish = (dx) => {
    dragging = false;
    card.style.transition = '';
    card.style.transform = '';
    if (dx < -30) wrap.classList.add('open');
    else if (dx > 30) wrap.classList.remove('open');
    justDragged = moved > 6;
    setTimeout(() => { justDragged = false; }, 60);
  };

  card.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    startX = e.clientX; dragging = true; moved = 0;
    card.style.transition = 'none';
  });

  card.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = e.clientX - startX;
    moved = Math.abs(dx);
    if (moved < 4) return;
    const base = wrap.classList.contains('open') ? -SWIPE_W : 0;
    card.style.transform =
      `translateX(${Math.max(-SWIPE_W, Math.min(0, base + dx))}px)`;
  });

  card.addEventListener('pointerup', (e) => dragging && finish(e.clientX - startX));
  card.addEventListener('pointercancel', () => dragging && finish(0));
  card.addEventListener('pointerleave', (e) => dragging && finish(e.clientX - startX));

  // 触控板双指横滑
  card.addEventListener('wheel', (e) => {
    if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
    e.preventDefault();
    if (e.deltaX > 8) wrap.classList.add('open');
    if (e.deltaX < -8) wrap.classList.remove('open');
  }, { passive: false });
}

async function archiveList(url) {
  try {
    const data = await (await fetch(url)).json();
    if (Array.isArray(data)) return data;
    toast(data.msg || '读取学习记录失败');
  } catch { toast('无法读取学习记录，请检查服务'); }
  return [];
}

async function post(url, body) {
  try {
    const res = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({...body,page}),
    });
    if (res.ok || res.status === 409) return await res.json();
  } catch {}
  return {ok:false, msg:'请求失败，请检查服务后重试'};
}

/* 带可选操作的提示条。删除这类不可逆动作靠它给撤销的机会，
   比弹个确认框打断流程好 —— 确认框会让人养成条件反射点确定。 */
let toastTimer = null;
function toast(text, actionLabel, onAction, ms = 6000) {
  clearTimeout(toastTimer);
  const box = $('#toast');
  box.innerHTML = `<span>${esc(text)}</span>` +
    (actionLabel ? `<button class="toast-act" data-tip="执行提示中的操作">${esc(actionLabel)}</button>` : '');
  box.classList.add('on');
  if (actionLabel) {
    $('.toast-act', box).addEventListener('click', () => {
      box.classList.remove('on');
      onAction();
    });
  }
  toastTimer = setTimeout(() => box.classList.remove('on'), ms);
}

/* ==================== 选词浮层 ==================== */
let pop = null;
const closePop = () => { if (pop) { pop.remove(); pop = null; } };

document.addEventListener('mousedown', (e) => {
  if (pop && !pop.contains(e.target)) closePop();
});

// 选区先提供本地操作。只有点击「解释」才发送选区和所在句，避免复制时自动上传。
document.addEventListener('mouseup', e => {
  if (pop?.contains(e.target)) return;
  const sel = window.getSelection();
  const text = sel.toString().trim();
  if (!text || text.length > 600 || !/[a-z]/i.test(text) || !e.target.closest('.en,.md')) return closePop();
  const range = sel.getRangeAt(0);
  const rect = range.getBoundingClientRect();
  const context = (range.startContainer.parentElement.closest('p,li,td,blockquote,.en')?.textContent || '').slice(0,800);
  closePop();
  const card = pop = document.createElement('div');
  card.className = 'pop';
  card.innerHTML = `<div class="w">${esc(text)}</div><div class="def"></div>
    <div class="acts">
      <button class="pill acc" data-tip="结合所在句解释这个表达">解释</button>
      <button class="pill" data-tip="听选中的英文">朗读</button>
      <button class="pill" data-tip="把这段内容放到答疑输入框">引用追问</button>
      <button class="pill" data-tip="在新标签页查看剑桥词典">剑桥 ↗</button>
      <button class="pill" data-tip="保存简释，已有笔记不会被覆盖">加入生词本</button>
    </div>`;
  document.body.append(card);
  function place() {
    card.style.left = Math.max(10, Math.min(rect.left, innerWidth - card.offsetWidth - 12)) + scrollX + 'px';
    card.style.top = Math.max(8, Math.min(rect.bottom + 8, innerHeight - card.offsetHeight - 12)) + scrollY + 'px';
  }
  const module = currentModule();
  const [lookup, play, quote, cam, add] = $$('button', card);
  if (text.split(/\s+/).length > 10) { cam.hidden = true; add.hidden = true; }
  place();
  play.onclick = () => speak(card, text, play);
  quote.onclick = () => {
    $('.nav [data-view=chat]').click();
    addQuestion('关于「' + text + '」，');
  };
  cam.onclick = () => window.open('https://dictionary.cambridge.org/dictionary/english-chinese-simplified/' +
    encodeURIComponent(text), '_blank', 'noopener');
  let definition = '';
  async function explain() {
    lookup.disabled = add.disabled = true;
    $('.def', card).textContent = '查询中…';
    const r = await post('/api/lookup', {word:text, context, module});
    if (pop !== card) return;
    definition = r.ok ? r.def : '';
    $('.def', card).textContent = definition || r.msg;
    stamp($('.def', card), r.source);
    lookup.disabled = add.disabled = false;
    place();
    return definition;
  }
  lookup.onclick = explain;
  add.onclick = async () => {
    if (!definition && !await explain()) return;
    add.disabled = true;
    const r = await post('/api/word/save', {word:text, usage:definition, only_new:true});
    if (!r.ok) { add.disabled = false; toast(r.msg); return; }
    lookup.disabled = true;
    add.textContent = r.action === 'exists' ? '已在生词本' : '已加入';
    afterWordSaved();
  };
});
document.addEventListener('keydown', e => { if (e.key === 'Escape') closePop(); });

// 例句保持可选择文本，按钮不参与朗读。
document.addEventListener('click', e => {
  const button = e.target.closest('.example-play');
  if (button) {
    e.stopPropagation();
    const example = button.previousElementSibling;
    speak(example, example.textContent, button);
  }
}, true);

async function refreshPracticeCount() {
  const items = await archiveList('/api/archive?filter=draft');
  $('#p-count').textContent = items.length ? `${items.length} 条` : '还是空的';
}

/* ========== 悬停提示 ==========
   用事件委托而不是启动时遍历绑定：卡片、折叠线索这些是动态插入的，
   一次性绑定拿不到它们。
   自己的浮层而不是原生 title：原生延迟各浏览器不一致、样式也没法统一。
   1 秒延迟是刻意的 —— 太快会在鼠标路过时乱闪。 */
let tipEl = null, tipTimer = null, tipFor = null;

function hideTip() {
  clearTimeout(tipTimer);
  tipFor = null;
  if (tipEl) { tipEl.remove(); tipEl = null; }
}

function showTip(el) {
  if (tipEl) tipEl.remove();
  tipEl = document.createElement('div');
  tipEl.className = 'tip';
  tipEl.textContent = el.dataset.tip;
  document.body.appendChild(tipEl);
  const r = el.getBoundingClientRect();
  const w = tipEl.offsetWidth;
  const h = tipEl.offsetHeight;
  tipEl.style.left = Math.max(8, Math.min(
    r.left + scrollX + r.width / 2 - w / 2, innerWidth - w - 8)) + 'px';
  // 下方放不下就翻到上方，免得贴在视口边缘被截掉
  const below = r.bottom + scrollY + 8;
  tipEl.style.top = (r.bottom + h + 16 > innerHeight ? r.top + scrollY - h - 8 : below) + 'px';
}

document.addEventListener('mouseover', (e) => {
  const el = e.target.closest && e.target.closest('[data-tip]');
  if (!el || el === tipFor) return;
  hideTip();
  tipFor = el;
  tipTimer = setTimeout(() => { if (tipFor === el) showTip(el); }, el.matches('.origin') ? 180 : 1000);
});
document.addEventListener('mouseout', (e) => {
  const el = e.target.closest && e.target.closest('[data-tip]');
  if (el && el === tipFor) hideTip();
});
document.addEventListener('click', hideTip, true);
window.addEventListener('scroll', hideTip, { passive: true });

/* ========== 初始 ========== */
async function refreshTotal() {
  const items = await archiveList('/api/archive?filter=all');
  $('#arc-count').textContent = items.length;
}
refreshTotal();
refreshPracticeCount();

/* 词典首页。首屏精选在本地展示，只有用户主动查询才请求模型。 */
function updateRecents(word) {
  const box = $('#recent-words');
  let recent = [];
  try {
    const saved = JSON.parse(localStorage.getItem('sn-recent-words') || '[]');
    if (Array.isArray(saved)) recent = saved.filter(x => typeof x === 'string');
  } catch {}
  if (word) {
    recent = [word, ...recent.filter(x => x.toLowerCase() !== word.toLowerCase())].slice(0, 5);
    try { localStorage.setItem('sn-recent-words', JSON.stringify(recent)); } catch {}
  }
  box.textContent = recent.length ? '最近查过' : '';
  for (const term of recent) {
    const b = document.createElement('button');
    b.textContent = term;
    b.dataset.tip = '查询 ' + term;
    b.onclick = () => {
      if ($('#w-go').disabled || $('#w-more-send').disabled) return;
      $('#w-add').value = term;
      $('#w-go').click();
    };
    box.append(b);
  }
}

// 只移动完整的小节，不切开例句、列表或表格，保留原始模型正文用于追问和存档。
function layoutEntry(md) {
  const blocks = [...md.children];
  if (md.querySelector('table')) return;
  const headings = blocks.filter(b => b.matches('.md-h,.md-sec'));
  const firstTopic = headings.findIndex(h => /场景|近义|辨析|记忆|联想/.test(h.textContent));
  // 右栏只收纳有清晰标题的延伸内容；所有义项、宽表格和原始顺序都保留。
  if (firstTopic > 0 && headings.length - firstTopic >= 2 &&
      headings.slice(firstTopic).every(h => h.textContent.length <= 16)) {
    const start = blocks.indexOf(headings[firstTopic]);
    const left = document.createElement('div'), right = document.createElement('div');
    left.append(...blocks.slice(0, start));
    const tabs = document.createElement('div');
    tabs.className = 'entry-tabs';
    right.append(tabs);
    const topics = headings.slice(firstTopic);
    topics.forEach((heading, i) => {
      const button = document.createElement('button');
      button.textContent = heading.textContent.replace(/^\d+[.、 ]*/, '');
      button.dataset.tip = '查看' + button.textContent;
      const panel = document.createElement('div');
      panel.className = 'topic-body';
      panel.append(...blocks.slice(blocks.indexOf(heading) + 1,
        topics[i + 1] ? blocks.indexOf(topics[i + 1]) : blocks.length));
      if (!panel.childElementCount) panel.append(heading);
      tabs.append(button);
      right.append(panel);
      button.onclick = () => {
        [...tabs.children].forEach(b => b.setAttribute('aria-pressed', String(b === button)));
        $$('.topic-body', right).forEach(p => { p.hidden = p !== panel; });
        button.blur();
      };
    });
    tabs.firstElementChild.click();
    md.replaceChildren(left, right);
    md.classList.add('spread');
    return;
  }
  if (md.textContent.length < 180) return;
  const total = md.textContent.length;
  let split = 0, length = 0, best = 0.22;
  for (const [index, block] of blocks.entries()) {
    const distance = Math.abs(length / total - 0.5);
    if (block.matches('.md-h,.md-sec') && distance < best) {
      split = index;
      best = distance;
    }
    length += block.textContent.length;
  }
  if (!split) return;
  const left = document.createElement('div'), right = document.createElement('div');
  left.append(...blocks.slice(0, split));
  right.append(...blocks.slice(split));
  md.replaceChildren(left, right);
  md.classList.add('spread');
}

$('#book-link').onclick = () => {
  $('.nav [data-view=word]').click();
  if (!$('#w-section').classList.contains('open')) $('#w-book').click();
  $('#w-section').scrollIntoView({block:'start', behavior:'smooth'});
};
updateRecents();
refreshWordCount();
