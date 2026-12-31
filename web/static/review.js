// 首页只读本机笔记。点击继续或出题后才切换学习上下文。
function wordMeaning(body) {
  const text = (body || '').replace(/^熟练度 [\d.]+\/5 · /, '');
  const lines = text.split('\n').filter(l => l.trim());
  const cells = line => line.trim().replace(/^\||\|$/g, '').split('|').map(plainText);
  for (let i = 0; i + 2 < lines.length; i++) {
    if (!lines[i].includes('|') || !lines[i+1].includes('---')) continue;
    const col = cells(lines[i]).findIndex(v => /中文|释义|含义/.test(v));
    if (col >= 0 && cells(lines[i+2])[col]) return cells(lines[i+2])[col];
  }
  const clean = lines.map(l => plainText(l).replace(/^[-•\d.、\s]+/, ''));
  const meaning = /(?:中文(?:释义|解释|意思)?|核心(?:含义|义项|义|意思)|基本含义|释义|词义)(?:[】\s:：]+|$)(.*)/;
  for (let i = 0; i < clean.length; i++) {
    const hit = clean[i].match(meaning);
    if (!hit) continue;
    const gloss = hit[1] || clean[i+1];
    if (gloss && /[\u4e00-\u9fff]/.test(gloss)) return gloss;
  }
  return clean.find(l => /[\u4e00-\u9fff]/.test(l) &&
    !/^(?:【?(?:中文释义|中文|词性|释义|核心含义|核心义|含义|例句|音标|基本信息|单词|中文解释)】?[:：]?|.*音标.*)$/.test(l)) ||
    glossOf(text) || '尚无释义';
}

function previewMarkup(it) {
  let title = it.title, gist = '';
  if (it.kind === 'word') gist = wordMeaning(it.body);
  if (it.kind === 'parse' || it.kind === 'chat') {
    const text = it.full || it.body || '';
    const lines = text.split('\n').map(plainText).filter(Boolean);
    const labeled = pattern => {
      const i = lines.findIndex(l => pattern.test(l));
      return i < 0 ? '' : lines[i].replace(pattern, '').trim() || lines[i+1];
    };
    const parse = it.kind === 'parse';
    title = labeled(parse ? /^[-\s【]*原句[】\s:：]*/ : /^[-\s【]*(?:核心问题|问题|疑问)[】\s:：]*/) ||
      (parse && lines.find(l => /[A-Za-z]+ [A-Za-z]+/.test(l))) || noteTitle(text);
    gist = labeled(parse ? /^[-\s【]*(?:句子)?主干[】\s:：]*/ : /^[-\s【]*(?:关键结论|结论|答案|回答)[】\s:：]*/) || noteGloss(text);
    if (parse && gist) gist = '主干或要点 · ' + gist;
  }
  return `<div class="arc-new en">${esc(plainText(title))}</div>` +
    (gist ? `<div class="excerpt">${esc(gist)}</div>` : '');
}

function pickRecord(items) {
  return items[Math.floor(Math.random() * items.length)];
}

function renderMemory(box, items, change = false) {
  if (!items.length) {
    box.textContent = '有了学习记录，这里会随机展示一条供你回顾。';
    return;
  }
  const last = items.find(it => it.kind === box.lastItem?.kind && it.id === box.lastItem.id);
  const it = change && items.length > 1 ? pickRecord(items.filter(x => x !== last)) : last || pickRecord(items);
  box.lastItem = it;
  const word = it.kind === 'word';
  const extra = it.full || it.note || it.body;
  box.innerHTML = `<div class="row"><span class="label acc">随机回顾 · ${it.kindLabel}</span>
    <small>${esc(it.when)}</small>
    ${items.length > 1 ? '<button class="pill shuffle" data-tip="从历史中随机换一条">换一条 ↻</button>' : ''}</div>
    ${word ? `<div class="entry-line"><h1 class="en">${esc(it.title)}</h1>
      <button class="pill listen" data-tip="听这个词的发音">朗读</button>
      <button class="pill resume" data-tip="回到单词页，带着这篇笔记继续问">继续追问 ↗</button></div>` :
      `${it.old ? `<div>原句 · ${esc(it.old)}</div>` : ''}
       ${it.minimal ? `<div>最小修改 · ${esc(it.minimal)}</div>` : ''}${previewMarkup(it)}`}
    ${word && box.id === 'word-memory' ? `<div class="md">${mdToHtml(extra || '')}</div>` :
      `${word ? `<div>${esc(wordMeaning(extra))}</div>` : ''}
       ${extra ? `<details><summary>查看完整笔记</summary><div class="md">${mdToHtml(extra)}</div></details>` : ''}`}`;
  if ($('.shuffle', box)) $('.shuffle', box).onclick = () => renderMemory(box, items, true);
  if (!word) return;
  if (box.id === 'word-memory') layoutEntry($('.md', box));
  $('.listen', box).onclick = e => speak($('h1', box), it.title, e.currentTarget);
  $('.resume', box).onclick = () => openReviewWord(it.title, false);
}

async function openReviewWord(word, quiz) {
  $('.nav [data-view=word]').click();
  if ($('#w-stage').dataset.stage === '3' || $('#w-go').disabled || $('#w-more-send').disabled)
    return toast('请先完成当前测验或等待回答结束');
  if (await showSavedWord(word) && quiz) {
    toast('正在为 ' + word + ' 出题…');
    await startQuiz(word, null);
  }
}

let archiveRows = [];
function filterArchive() {
  const query = $('#a-search').value.trim().toLowerCase();
  const rows = archiveRows.filter(it => !query ||
    [it.title, it.old, it.minimal, it.scene, it.note, it.full, it.body].join(' ').toLowerCase().includes(query));
  for (const button of $$('[data-filter]')) {
    const kind = button.dataset.filter;
    button.dataset.label ||= button.textContent;
    const matches = kind === 'all' ? rows : rows.filter(it => it.kind === kind);
    button.textContent = button.dataset.label + ' ' + matches.length;
    if (!button.classList.contains('acc')) continue;
    renderCards(matches, $('#a-list'), loadArchive);
    if (!matches.length) $('#a-list').textContent = query ? '没有匹配的记录' : '还没有这类记录';
  }
}

async function loadArchive() {
  archiveRows = await archiveList('/api/archive?filter=all');
  $('#arc-count').textContent = archiveRows.length;
  filterArchive();
  renderMemory($('#archive-memory'), archiveRows);
  const words = archiveRows.filter(it => it.kind === 'word');
  const scored = words.filter(w => w.proficiency != null && Number.isFinite(Number(w.proficiency)));
  const lowest = Math.min(...scored.map(w => w.proficiency));
  const weak = pickRecord(scored.length ? scored.filter(w => Number(w.proficiency) === lowest) : words);
  $('#a-weak small').textContent = weak ?
    weak.title + ' · ' + (scored.length ? lowest + '/5' : '尚未测过') : '先存入一个单词';
  $('#a-weak').disabled = !weak;
  $('#a-weak').onclick = () => openReviewWord(weak.title, true);
}

$('#a-search').oninput = filterArchive;
$$('[data-filter]').forEach(button => button.onclick = () => {
  $$('[data-filter]').forEach(b => b.classList.toggle('acc', b === button));
  filterArchive();
});

for (const [id, url] of [['#a-analyze','/api/archive/analyze'], ['#a-structure','/api/parse/review']]) {
  $(id).onclick = async () => {
    const box = $('#a-report');
    box.innerHTML = '<div class="card md caret">正在分析…</div>';
    const md = $('.md', box);
    const buttons = [$('#a-analyze'), $('#a-structure')];
    buttons.forEach(b => b.disabled = true);
    let raw = '', origin = '', error = '';
    try {
      await stream(url, {module:'archive'}, m => {
        if (m.source) origin = m.source;
        if (m.delta) { raw += m.delta; md.textContent = raw; }
        if (m.warn || m.error) error = m.warn || m.error;
      });
      md.innerHTML = mdToHtml(raw || error || '没有收到分析结果，请重试');
      if (raw && error) md.append(document.createTextNode(error));
      stamp(box, origin);
    } catch { md.textContent = '分析中断，请重试'; }
    finally {
      buttons.forEach(b => b.disabled = false);
      md.classList.remove('caret');
    }
  };
}

async function refreshMemory(view, kind) {
  const rows = await archiveList('/api/archive?filter=' + kind);
  const box = $('#' + view + '-memory');
  if (view === 'word' && !rows.length) {
    // 只查过、还没存笔记时，本地只有词头。由用户主动重新查询。
    const recent = $$('#recent-words button');
    if (recent.length) {
      const item = pickRecord(recent);
      box.innerHTML = `<div class="label acc">最近查过 · 随机回顾</div>
        <div class="entry-line"><h1>${esc(item.textContent)}</h1>
        <button class="pill" data-tip="重新查询这个词的释义和用法">重新查询</button></div>`;
      $('button', box).onclick = () => item.click();
      return;
    }
  }
  renderMemory(box, rows);
}
for (const [view, kind] of Object.entries({word:'word', practice:'draft', parse:'parse'})) {
  $('.nav [data-view=' + view + ']').addEventListener('click', () => refreshMemory(view, kind));
}
refreshMemory('word', 'word');
