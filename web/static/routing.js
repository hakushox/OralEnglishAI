// 模型策略由后端决定。页脚显示预计来源，实际使用的模型随回答返回。
const moduleNames = {word:'单词', chat:'英语答疑', practice:'表达批改', parse:'长难句', archive:'档案分析'};
const modeNames = {smart:'智能', cloud:'仅云端', local:'仅本地', local_first:'本地优先', custom:'按模块'};
const providerNames = {groq:'Groq', cloudflare:'Cloudflare'};
let routeBusy = false;
function currentModule() {
  return $('.nav button.on')?.dataset.view || 'word';
}
function legacyOrder() {
  return environment?.legacy_order && localStorage.getItem('sn-order') === 'local' ? 'local' : 'cloud';
}
function modeFor(module) {
  const route = environment?.routing;
  if (!route) return 'local';
  if (module === 'practice' && legacyOrder() === 'local') return 'local_first';
  return route.mode === 'custom' ? route.modules[module] || 'smart' : route.mode;
}
function deviceOnly() {
  return modeFor(currentModule()) === 'local';
}
function cloudReady(key) {
  return ['saved','source'].includes(environment.cloud[key]);
}
function showRoute() {
  if (!environment?.routing) return;
  const module = currentModule(), mode = modeFor(module), route = environment.routing;
  const target = (route.mode === 'custom' && route.cloud[module]) || route.cloud.default || 'auto';
  const provider = target.split('/')[0];
  const ready = provider === 'auto' ? Object.keys(providerNames).some(cloudReady) : cloudReady(provider);
  const local = environment.models.includes(environment.preferences[module]) ?
    environment.preferences[module] : environment.local_model;
  const remote = provider === 'auto' ? '云端自动' :
    (providerNames[provider] || '云端') + (target.includes('/') ? ' · ' + target.split('/').pop() : '');
  const localName = local ? 'Ollama · ' + local : '本地未就绪';
  let expected = ready ? remote : '云端未配置';
  if (mode === 'local') expected = localName;
  if (mode === 'smart' && !ready) expected += ' → ' + localName;
  if (mode === 'local_first') expected = local ? localName : '本地未就绪 → ' + expected;
  $('#route-now').textContent = modeNames[mode] + ' · ' + expected + ' ↗';
  $('#route-now').hidden = false;
  $('#practice-route').textContent = modeNames[modeFor('practice')] + ' · 设置';
}

function fillCloud(select, env) {
  const key = select.dataset.cloud;
  select.replaceChildren(new Option(key === 'default' ? '自动 · 已配置平台' : '跟随默认云端', ''));
  if (key !== 'default') select.add(new Option('自动 · 已配置平台', 'auto'));
  for (const [provider, names] of Object.entries(env.cloud_models)) {
    const group = document.createElement('optgroup');
    group.label = providerNames[provider] + (cloudReady(provider) ? ' · 已配置' : ' · 未配置');
    group.append(new Option(providerNames[provider] + ' · 自动选择', provider));
    for (const name of names) group.append(new Option(providerNames[provider] + ' · ' + name, provider + '/' + name));
    select.append(group);
  }
  const saved = env.routing.cloud[key] || '';
  if (![...select.options].some(o => o.value === saved)) select.add(new Option('原模型不可用，请重新选择', saved));
  select.value = saved;
}

function renderRoutes(env) {
  const route = env.routing;
  if (!route) return;
  const custom = route.mode === 'custom';
  for (const b of $$('[data-mode]')) b.setAttribute('aria-pressed', String(b.dataset.mode === route.mode));
  $('#route-help').textContent = ({
    smart:'优先云端，未配置或生成失败时切换到本地。回复角标会显示切换原因。',
    cloud:'只使用云端大模型。指定平台或模型后，失败时不会转给其他平台或本地模型。',
    local:'学习内容只交给本机 Ollama。停用联网朗读和实时字幕，使用设备英语语音和本地 Whisper。',
    custom:'展开模块分别设置。智能优先云端，本地优先则相反。仅本地和仅云端都不会跨端切换。'
  })[route.mode];
  $('#cloud-default-row').hidden = route.mode === 'local';
  $('#module-routes').hidden = !custom;
  $('#model-picker details').hidden = custom;
  for (const [key, label] of Object.entries(moduleNames)) {
    let box = $('#policy-' + key);
    if (!box) {
      box = document.createElement('details');
      box.id = 'policy-' + key;
      box.innerHTML = '<summary>' + label + '<span></span></summary>' +
        '<label class="model-line">调用策略<select data-policy="' + key + '"></select></label>' +
        '<label class="model-line">云端模型<select data-cloud="' + key + '"></select></label>';
      for (const mode of ['smart','local_first','local','cloud'])
        $('select', box).add(new Option(modeNames[mode], mode));
      $('#module-routes').append(box);
    }
    const mode = route.modules[key] || 'smart';
    $('summary span', box).textContent = modeNames[mode];
    $('[data-policy]', box).value = mode;
    $('[data-cloud]', box).parentElement.hidden = mode === 'local';
    const line = $('[data-module="' + key + '"]').parentElement;
    line.firstChild.textContent = custom ? '本地模型' : label;
    line.hidden = custom && mode === 'cloud';
    const parent = custom ? box : $('#model-picker details');
    if (line.parentElement !== parent) parent.append(line);
  }
  for (const select of $$('[data-cloud]')) fillCloud(select, env);
  const notice = $('#route-status');
  notice.textContent = route.damaged ? '策略文件损坏，暂时仅用本地。请重新选择策略。' :
    route.mode === 'cloud' && !Object.keys(providerNames).some(cloudReady) ?
      '尚未配置云端密钥，请展开下方「云端密钥」完成配置。' : '';
  showRoute();
}

async function updateRoute(mode, key, value) {
  if (routeBusy || !environment?.routing) return;
  if ($('.field.recording')) {
    renderRoutes(environment);
    return alert('请先结束录音再切换模型策略。');
  }
  const route = environment.routing;
  const next = {mode:route.mode, modules:{...route.modules}, cloud:{...route.cloud}};
  if (mode === 'mode') next.mode = value;
  else next[mode][key] = value;
  routeBusy = true;
  const controls = $$('[data-mode],[data-cloud],[data-policy]');
  controls.forEach(el => el.disabled = true);
  $('#route-status').textContent = '保存中…';
  const result = await localAction('model/routing', next);
  if (result.ok) {
    stopSpeech();
    environment.routing = next;
    environment.legacy_order = false;
  }
  renderRoutes(environment);
  if (!result.ok) $('#route-status').textContent = result.msg;
  controls.forEach(el => el.disabled = false);
  routeBusy = false;
}
$('#route-modes').onclick = e => {
  if (e.target.dataset.mode) updateRoute('mode', '', e.target.dataset.mode);
};
$('#system-panel').addEventListener('change', e => {
  const {policy, cloud} = e.target.dataset;
  if (policy) updateRoute('modules', policy, e.target.value);
  if (cloud) updateRoute('cloud', cloud, e.target.value);
});
$('#route-now').onclick = $('#practice-route').onclick = () => {
  openSettings();
  $('#system-panel').scrollTop = 0;
  const active = $('#policy-' + currentModule());
  if (active) active.open = true;
};
