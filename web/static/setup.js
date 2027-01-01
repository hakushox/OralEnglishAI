// 启动检查只读状态。下载、安装及退出都必须由本机页面确认。
let runtimeInfo, environment, voiceReady = false, pollTimer, newVersion = '', stopping = false;
const settings = $('#system-panel');
function openSettings() {
  if (!settings.open) settings.showModal();
  checkEnv();
}
$('#system-open').onclick = $('#version-label').onclick = openSettings;
$('#system-close').onclick = () => settings.close();
$('#model-refresh').onclick = () => checkEnv();
$('#voice-enable').onclick = enableVoice;

async function localAction(path, payload = {}) {
  try {
    const r = await fetch('/api/' + path, {
      method:'POST', headers:{'Content-Type':'application/json', 'X-SpeakNatural':runtimeInfo.instance},
      body:JSON.stringify(payload)
    });
    if (r.ok || r.status === 409) return await r.json();
  } catch {}
  return {ok:false, msg:'服务已断开或版本已变化，请刷新页面。'};
}

function banner() {
  const s = environment.stt, pull = environment.pull || {};
  let message = '', action = '', percent = '';
  if (pull.phase === 'pulling') message = pull.message;
  else if (['loading','downloading','error'].includes(s.phase)) {
    message = s.msg;
    if (s.phase === 'downloading') percent = `<span class="sb-bar"><i style="width:${s.percent}%"></i></span>`;
    if (s.phase === 'error') action = '重新启用';
  } else if (newVersion) {
    message = '发现新版 ' + newVersion;
    action = '查看更新';
  } else if (!environment.local_model && !Object.values(environment.cloud || {}).some(x => x === 'saved' || x === 'source')) {
    message = runtimeInfo.installed ? '首次使用请配置本地英语模型，已有笔记可直接浏览。' : '未检测到本地模型，云端需要有效密钥。';
    action = '配置模型';
  }
  sysbar(message ? `<span>${esc(message)}</span>${percent}${action ?
    `<button class="pill" data-tip="打开设置与更新">${action}</button>` : ''}` : '', s.phase === 'error');
  const button = $('#sysbar button');
  if (button) button.onclick = openSettings;
}

async function checkEnv() {
  clearTimeout(pollTimer);
  try {
    const env = await (await fetch('/api/env', {cache:'no-store'})).json();
    if (!env.stt) { $('#model-state').textContent = env.msg || '无法读取模型设置。'; return; }
    environment = env;
    renderModels(env);
    renderRoutes(env);
    cloudStatus();
    const s = env.stt, pull = env.pull || {}, busy = pull.phase === 'pulling';
    const model = $('#model-install');
    model.hidden = !env.ollama || !!env.local_model;
    model.disabled = busy;
    model.textContent = busy ? '安装中…' : '下载 ' + env.model;
    $('#ollama-link').hidden = !!env.ollama;
    $('#ollama-link').href = 'https://ollama.com/download/' + env.system;
    $('#model-state').textContent = env.local_model ? env.local_model + ' · 当前默认，共 ' + env.models.length + ' 个本地对话模型' :
      !env.ollama ? '请从官网安装并打开 Ollama，然后点击重新检测。公开安装包不含云端密钥。' :
      pull.message || 'Ollama 已连接。下载模型后即可使用本地查词、批改和答疑。';
    const wasLoading = ['loading','downloading'].includes(window.lastVoicePhase);
    window.lastVoicePhase = s.phase;
    voiceReady = !!s.ready;
    const loading = ['loading','downloading'].includes(s.phase);
    $('#voice-enable').hidden = loading || voiceReady;
    $('#voice-state').textContent = voiceReady ? '本地转写已就绪，点击输入框旁的麦克风开始。' :
      s.phase === 'idle' ? '默认关闭。只在确认后加载模型，朗读无需安装。' : s.msg;
    if (wasLoading && voiceReady) toast('语音已就绪，点击麦克风开始录音');
    banner();
    if (busy || loading) pollTimer = setTimeout(checkEnv, 2500);
  } catch {
    $('#model-state').textContent = '暂时无法读取本机状态，请重新检测。';
  }
}

function renderModels(env) {
  const names = env.models || [], prefs = env.preferences || {};
  $('#model-picker').hidden = !names.length && !Object.keys(prefs).length;
  for (const select of settings.querySelectorAll('[data-module]')) {
    const module = select.dataset.module, selected = prefs[module] || '';
    const label = module === 'default' ? '自动推荐' : '跟随默认';
    const fallback = module === 'default' ? names[0] : env.local_model;
    select.replaceChildren(new Option(label + (fallback ? ' · ' + fallback : ''), ''));
    for (const name of names) select.add(new Option(name, name));
    if (selected && !names.includes(selected)) select.add(new Option(selected + '（暂不可用）', selected));
    select.value = selected;
  }
}

$('#system-panel').onchange = async event => {
  const select = event.target;
  if (!select.dataset.module) return;
  select.disabled = true;
  const r = await localAction('model/select', {module:select.dataset.module, name:select.value});
  if (!r.ok) alert(r.msg);
  await checkEnv();
  select.disabled = false;
};

function clearSecrets() {
  $('#cloud-key').value = $('#cloud-account').value = '';
}
function cloudStatus() {
  const provider = $('#cloud-name').value;
  const state = environment?.cloud?.[provider];
  $('#cloud-account-row').hidden = provider !== 'cloudflare';
  $('#cloud-restore').hidden = state === 'saved';
  $('#cloud-remove').hidden = state !== 'saved';
  $('#cloud-status').textContent = ({
    saved:'已启用系统凭据，双语阅读扩展可按策略使用。实际可用性以请求结果为准。',
    source:'源码配置仅供桌面使用。扩展需要保存或启用系统密钥。',
    locked:'无法访问系统凭据，请检查授权或安装依赖。'
  })[state] || '尚未启用。保存或启用已有密钥后，桌面端和双语阅读扩展可按策略使用。';
}
settings.addEventListener('close', clearSecrets);
$('#cloud-name').onchange = () => { clearSecrets(); cloudStatus(); };
async function changeSecret(remove, restore = false) {
  const provider = $('#cloud-name').value;
  if (remove && !confirm('移除此平台在系统中保存的密钥？')) return;
  const payload = {provider, remove, restore};
  if (!remove && !restore) {
    payload.key = $('#cloud-key').value.trim();
    payload.account = $('#cloud-account').value.trim();
    if (!payload.key) return alert('请先输入密钥。');
  }
  const fields = $('#cloud-settings').querySelectorAll('button,input,select');
  fields.forEach(el => el.disabled = true);
  clearSecrets();
  const r = await localAction('cloud/credentials', payload);
  if (!r.ok) alert(r.msg);
  await checkEnv();
  fields.forEach(el => el.disabled = false);
}
$('#cloud-restore').onclick = () => changeSecret(false, true);
$('#cloud-save').onclick = () => changeSecret(false);
$('#cloud-remove').onclick = () => changeSecret(true);

async function enableVoice() {
  if (!runtimeInfo || !environment) return toast('正在检测运行环境，请稍后再试');
  const s = environment.stt;
  if (s.ready || ['loading','downloading'].includes(s.phase)) return openSettings();
  const size = s.cached ? '优先加载已有的语音模型，缺失文件可能需要联网补齐。' :
    '将从 Hugging Face 下载约 1.5 GB 的 Whisper 语音模型。';
  if (!confirm('启用语音输入？\n' + size + '\n录音定稿在本机处理。仅本地模式停用联网字幕。其他模式下，浏览器实时字幕可能向语音服务发送音频。\n准备完成后，再点麦克风开始录音。')) return;
  const r = await localAction('voice/enable');
  if (!r.ok) return alert(r.msg);
  await checkEnv();
}

$('#model-install').onclick = async e => {
  if (!confirm('通过本机 Ollama 安装 ' + environment.model + '？下载需要数 GB 流量及磁盘空间。')) return;
  const b = e.currentTarget;
  b.disabled = true;
  const r = await localAction('model/install');
  if (!r.ok) alert(r.msg);
  await checkEnv();
};

async function checkUpdate() {
  const b = $('#update-check');
  b.disabled = true;
  $('#update-state').textContent = '正在检查…';
  const r = await localAction('update/check');
  b.disabled = false;
  newVersion = r.tag || '';
  $('#update-install').hidden = !newVersion || !runtimeInfo.installed;
  $('#update-state').textContent = !r.ok ? r.msg : !newVersion ? '当前已是最新版本。' :
    `发现 ${r.tag}（约 ${Math.ceil(r.size/1048576)} MB）。` + (runtimeInfo.installed ?
      '下载并校验后将打开安装包并退出当前服务。' : '源码版请通过 Git 更新。');
  if (environment) banner();
}
$('#update-check').onclick = checkUpdate;

function disconnected(text) {
  stopping = true;
  settings.close();
  $('#restart-note').hidden = false;
  $('#restart-note').textContent = text;
  window.scrollTo(0,0);
}

$('#update-install').onclick = async () => {
  if (!newVersion || !confirm('已保存当前工作？校验成功后会退出本机服务。请在系统安装器中完成升级。')) return;
  $('#update-check').disabled = $('#update-install').disabled = true;
  $('#update-state').textContent = '下载并核对安装包中，请保持程序运行…';
  const r = await localAction('update/install', {tag:newVersion});
  if (r.ok) disconnected('已打开安装包。Mac 请将应用拖入「应用程序」并替换旧版，Windows 请按安装向导操作。');
  else $('#update-state').textContent = r.msg;
  $('#update-check').disabled = $('#update-install').disabled = false;
};

$('#reader-connect').onclick = async () => {
  if (!confirm('将 Chrome 扩展连接到当前安装版？已有的源码版连接会被替换。')) return;
  const r=await localAction('reader/connect');
  toast(r.ok?'已连接，请加载扩展或重新加载并刷新网页。':r.msg);
};
$('#system-stop').onclick = async () => {
  if (!confirm(runtimeInfo?.desktop ? '退出 SpeakNatural？未保存的内容会丢失。' : '退出本机服务？请先保存所有页面的工作。')) return;
  const r = await localAction('exit');
  if (r.ok) disconnected(runtimeInfo?.desktop ? '正在退出程序…' : '正在退出程序。请关闭页面，再从应用或终端重新启动。');
  else alert(r.msg);
};

async function inspectRuntime() {
  if (stopping) return;
  const note = $('#restart-note');
  try {
    const now = await (await fetch('/api/runtime', {cache:'no-store'})).json();
    if (!runtimeInfo) {
      runtimeInfo = now;
      $('#reader-settings').hidden=!(now.installed && now.desktop);
      const label = $('#version-label');
      label.textContent = $('#system-version').textContent = 'SpeakNatural ' + now.version + (now.installed ? '' : ' · 源码版');
      label.dataset.tip = '启动时间 ' + now.started + '\n端口 ' + location.port;
      checkEnv();
      const panel = new URLSearchParams(location.search).get('panel');
      if (panel === 'settings' || panel === 'updates') {
        settings.showModal();
        if (panel === 'updates') $('#update-check').scrollIntoView({block:'nearest'});
        history.replaceState(null, '', location.pathname);
      }
      if (now.installed || panel === 'updates') checkUpdate();
      else $('#update-state').textContent = '源码版通过 Git 更新。';
    }
    const restarted = runtimeInfo.instance !== now.instance;
    const requested = new URLSearchParams(location.search).has('restart');
    note.hidden = !now.changed && !restarted && !requested;
    if (!note.hidden) {
      note.innerHTML = restarted ?
        '服务已重启，请保存输入后刷新。 <button class="pill" data-tip="重新载入页面">刷新页面</button>' :
        '检测到版本变化，请保存工作并退出后重新启动。 <button class="pill" data-tip="查看当前版本并退出旧程序">设置与更新</button>';
      $('button', note).onclick = restarted ? () => location.reload() : openSettings;
    }
  } catch {
    note.hidden = false;
    note.textContent = '无法连接当前服务，请检查启动窗口。若使用旧版，请先退出并重新启动。';
  }
}
inspectRuntime();
setInterval(() => { if (!document.hidden) inspectRuntime(); }, 15000);
window.addEventListener('focus', inspectRuntime);
