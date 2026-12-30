// 完整对话独立持久化。编辑旧问题、重新回答都另开分支，保留原始上下文。
const question = $('#c-input');
const bubbles = $('#c-bubbles');
const historyList = $('#history-list');
const chatStatus = $('#c-msg');
const promptStyle = $('#pref-text');
const defaultStyle = '用中文直答，优先日常美式对话和自然写作。保留我的句子框架，区分必须改和可选改。用同场景对比解释边界。';
const conversations = new Map();
let currentDialog, generating, savingNote = false;

function blankDialog(messages = []) {
  return { id: crypto.randomUUID(), version: 0, messages };
}
function fitQuestion() {
  question.style.height = 'auto';
  question.style.height = Math.min(question.scrollHeight + 2, 210) + 'px';
}
function draftKey() {
  return 'sn-draft-' + (currentDialog.version ? currentDialog.id : 'new');
}
function keepDraft() {
  localStorage.setItem(draftKey(), question.value);
  fitQuestion();
}
question.oninput = keepDraft;

function showHistory() {
  const search = $('#history-filter').value.toLowerCase().trim();
  historyList.replaceChildren();
  for (const dialog of conversations.values()) {
    if (!dialog.messages.some(m => m.content.toLowerCase().includes(search))) continue;
    const b = document.createElement('button');
    b.textContent = dialog.messages[0].content.slice(0, 42);
    b.dataset.tip = '继续讨论 · ' + b.textContent;
    b.classList.toggle('selected', currentDialog.id === dialog.id);
    b.onclick = () => {
      if (!openDialog(dialog)) return;
      if (innerWidth < 720) $('#workspace').classList.add('fold');
    };
    historyList.append(b);
  }
  if (!historyList.children.length) historyList.textContent = search ? '没有找到匹配的对话' : '发送后自动保存在本机';
}
$('#history-filter').oninput = showHistory;
$('#history-toggle').onclick = () => $('#workspace').classList.toggle('fold');
const narrowChat = matchMedia('(max-width: 720px)');
function fitHistory() { $('#workspace').classList.toggle('fold', narrowChat.matches); }
narrowChat.addEventListener('change', fitHistory);
fitHistory();

async function showDialogMemory(previous) {
  const rows = [...conversations.values()].filter(d => d.messages.some(m => m.role === 'assistant'));
  const pool = rows.filter(d => d !== previous);
  if (!pool.length) {
    const notes = await archiveList('/api/archive?filter=chat');
    if (notes.length && $('#dialog-memory') && !conversations.size)
      renderMemory($('#dialog-memory'), notes);
    return;
  }
  const d = pool[Math.floor(Math.random() * pool.length)];
  const answer = d.messages.find(m => m.role === 'assistant');
  const box = $('#dialog-memory');
  box.innerHTML = `<div class="label">随机回顾</div>
    <strong class="excerpt">${esc(d.messages[0].content)}</strong>
    <div class="excerpt">${esc(plainText(answer.content))}</div>
    <button data-tip="载入完整历史，保留新话题草稿">继续这段对话 ↗</button>
    ${rows.length > 1 ? '<button data-tip="随机回顾另一段对话">换一条</button>' : ''}`;
  $('button', box).onclick = () => openDialog(d);
  if (rows.length > 1) $('button:last-child', box).onclick = () => showDialogMemory(d);
}

function showMessages() {
  const list = currentDialog.messages;
  bubbles.innerHTML = list.length ? '' : `<div class="ask-start">
    <div class="label acc">英语答疑</div><h2>哪里拿不准？</h2>
    <p>贴上原句，或直接说说你的困惑。可以中英文混着问。</p>
    <div id="dialog-memory"></div>
  </div>`;
  for (const [index, message] of list.entries()) {
    const user = message.role === 'user';
    const row = document.createElement('article');
    row.className = user ? 'ask-user' : 'ask-answer';
    row.innerHTML = user ? `<div>${esc(message.content)}</div>` :
      `<div class="md">${mdToHtml(message.content)}</div>`;
    if (message.partial) row.insertAdjacentHTML('beforeend','<small>回答未完成，后续不会引用残缺内容</small>');
    const controls = document.createElement('footer');
    function action(label, tip, handler) {
      const button = document.createElement('button');
      button.textContent = label;
      button.dataset.tip = tip;
      button.onclick = () => { if (!generating && !savingNote) handler(); };
      controls.append(button);
    }
    if (user) {
      action('编辑', '复制到新对话编辑，保留原来的记录', () =>
        openDialog(blankDialog(list.slice(0, index)), message.content));
    } else {
      action('引用追问', '带着本轮回答继续提问', () => addQuestion('关于「' + plainText(message.content).slice(0, 120) + '」\n'));
      action('我来造句', '用刚讨论的表达造句，检查语境和用法', () => addQuestion('请检查我用上面表达造的句子，尽量少改。\n'));
      action('重新回答', '在新对话中重试，保留旧回答', () => {
        openDialog(blankDialog(list.slice(0, index - 1)), list[index - 1].content);
        sendQuestion();
      });
    }
    if (!user) stamp(controls, message.source);
    row.append(controls);
    bubbles.append(row);
  }
  if (!list.length) showDialogMemory();

  $('#c-save').disabled = !list.some(m => m.role === 'assistant' && !m.partial) || !!generating || savingNote;
  bubbles.scrollTop = bubbles.scrollHeight;
}

function addQuestion(text) {
  question.value += (question.value ? '\n' : '') + text;
  keepDraft();
  question.focus();
}
function openDialog(dialog, draft) {
  if (generating || savingNote) {
    toast('请先停止生成或等笔记保存完成');
    return false;
  }
  currentDialog = dialog;

  question.value = draft ?? localStorage.getItem(draftKey()) ?? '';
  chatStatus.textContent = '';
  $('#c-saved').replaceChildren();
  showMessages();
  showHistory();
  fitQuestion();
  return true;
}

async function persistDialog(dialog) {
  const saved = await post('/api/dialogs', dialog);
  if (!saved.ok) {
    chatStatus.textContent = saved.msg + '。本页仍可查看，尚未保存。';
    return false;
  }
  dialog.version = saved.version;
  const rest = [...conversations];
  conversations.clear();
  conversations.set(dialog.id, dialog);
  for (const [key, item] of rest) if (key !== dialog.id) conversations.set(key, item);
  showHistory();
  return true;
}

async function sendQuestion() {
  if (generating) return generating.abort();
  const text = question.value.trim();
  if (!text || savingNote) return;
  const controller = generating = new AbortController();
  const dialog = currentDialog;
  const oldKey = draftKey();
  const last = dialog.messages.at(-1);
  if (last?.role !== 'user' || last.content !== text) dialog.messages.push({role:'user', content:text});
  question.value = '';
  fitQuestion();
  $('#c-saved').replaceChildren();
  $('#c-send').textContent = '停止';
  chatStatus.textContent = '';
  showMessages();
  const pending = document.createElement('div');
  pending.className = 'ask-answer caret';
  pending.textContent = '正在思考…';
  bubbles.append(pending);
  bubbles.scrollTop = bubbles.scrollHeight;
  let content = '', error = '', source = '';
  try {
    if (await persistDialog(dialog)) {
      if (localStorage.getItem(oldKey) === text) localStorage.removeItem(oldKey);
      keepDraft();
    }
    await stream('/api/chat/send', {messages:dialog.messages, preference:localStorage.getItem('sn-pref') ?? defaultStyle}, ev => {
      if (ev.source) source = ev.source;
      if (ev.error || ev.warn) error = ev.error || ev.warn;
      if (!ev.delta) return;
      const atEnd = bubbles.scrollHeight - bubbles.scrollTop - bubbles.clientHeight < 65;
      content += ev.delta;
      pending.textContent = content;
      if (atEnd) bubbles.scrollTop = bubbles.scrollHeight;
    }, controller.signal);
  } catch {
    error = controller.signal.aborted ? '已停止生成' : '生成失败，请重试';
  } finally {
    if (!content.trim()) error ||= '没有收到回答，请重试';
    if (error) chatStatus.textContent = error;
    if (content.trim()) {
      dialog.messages.push({role:'assistant', content, source, partial:!!error});
      await persistDialog(dialog);
    } else if (!question.value) {
      question.value = text;
      keepDraft();
    }
    generating = null;
    $('#c-send').textContent = '发送';
    showMessages();
  }
}
$('#c-send').onclick = sendQuestion;
question.onkeydown = e => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    if (!generating) sendQuestion();
  }
};
$('#c-clear').onclick = () => { if (openDialog(blankDialog(), '')) question.focus(); };
$('#prefs').onclick = () => {
  promptStyle.value = localStorage.getItem('sn-pref') ?? defaultStyle;
  $('#pref-dialog').showModal();
};
$('#pref-dialog').onclose = e => {
  if (e.target.returnValue === 'save') localStorage.setItem('sn-pref', promptStyle.value);
  e.target.returnValue = '';
};
$('#c-save').onclick = async () => {
  if (savingNote || generating) return;
  savingNote = true;
  $('#c-save').disabled = true;
  chatStatus.textContent = '正在整理笔记…';
  const note = await post('/api/chat/save', {messages:currentDialog.messages});
  savingNote = false;
  chatStatus.textContent = note.ok ? '已保存到档案' : note.msg;
  $('#c-save').disabled = note.ok;
  if (!note.ok) return;
  $('#c-saved').innerHTML = `<div class="card md">${mdToHtml(note.note)}</div>`;
  stamp($('#c-saved .md'), note.source);
  refreshChatCount();
  refreshTotal();
  if ($('#c-section').classList.contains('open')) loadChatBook();
};

openDialog(blankDialog());
const initial = currentDialog;
const restoreId = sessionStorage.getItem('sn-chat');
fetch('/api/dialogs').then(r => r.json()).then(rows => {
  for (const row of rows) if (!conversations.has(row.id)) conversations.set(row.id, row);
  if (currentDialog === initial && !generating && !initial.messages.length) {
    const saved = restoreId && localStorage.getItem('sn-draft-' + restoreId);
    if (!question.value && saved && conversations.has(restoreId)) openDialog(conversations.get(restoreId));
    else { showDialogMemory(); showHistory(); }
  } else showHistory();
}).catch(() => { chatStatus.textContent = '历史对话读取失败，请刷新重试'; });
window.addEventListener('pagehide', () => sessionStorage.setItem('sn-chat', currentDialog.id));
$('.nav [data-view=chat]').addEventListener('click', () => {
  fitQuestion();
  bubbles.scrollTop = bubbles.scrollHeight;
});


$('#w-try').onclick = () => {
  const input = $('#w-more');
  if (!input.value) input.value = '请检查用词、搭配和语法，保留句子框架。我造的句子是 ';
  input.focus();
};
function wordPrompt(text) {
  if ($('#w-more').value || $('#w-more-send').disabled) return toast('请先处理当前的追问');
  $('#w-more').value = text;
  $('#w-more-send').click();
}
$('#w-compare').onclick = () => wordPrompt('请在同一场景换用近义表达，指出哪些可以互换，哪些会改变意思。');
$('#w-scene').onclick = () => wordPrompt('用一个场景对比日常对话、日常写作、正式写作。解释各自的语气。');
$('#w-discuss').onclick = async () => {
  if ($('#w-more-send').disabled) return toast('请等这一轮回答完成');
  const dialog = blankDialog([...wordState.messages]);
  if (openDialog(dialog, $('#w-more').value)) {
    savingNote = true;
    $('.nav [data-view=chat]').click();
    await persistDialog(dialog);
    savingNote = false;
    keepDraft();
    question.focus();
  }
};
