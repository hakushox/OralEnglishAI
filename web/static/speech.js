// 整个页面只允许一条朗读任务。先结束旧请求，避免音频晚到时打断下一句。
let playback;
const audioCache = new Map();
const speed = document.querySelector('#speed');
const soundBar = document.querySelector('#sound-bar');
const soundState = document.querySelector('#sound-state');
speed.value = localStorage.getItem('speech-rate') || '1';
speed.onchange = () => {
  localStorage.setItem('speech-rate', speed.value);
  if (playback?.audio) playback.audio.playbackRate = Number(speed.value);
  if (playback?.voice) speak(playback.el, playback.text, playback.btn);
};

function stopSpeech() {
  const old = playback;
  if (!old) return;
  playback = null;
  old.request.abort();
  clearTimeout(old.timeout);
  cancelAnimationFrame(old.frame);
  old.audio?.pause();
  if (old.voice) speechSynthesis.cancel();
  old.btn.removeAttribute('aria-busy');
  old.lit?.classList.remove('lit');
  soundBar.hidden = true;
}
document.querySelector('#silence').onclick = stopSpeech;

async function speak(el, text, btn) {
  if (!text?.trim()) return;
  stopSpeech();
  const module = currentModule();
  let offline = deviceOnly();
  const job = playback = { el, text, btn, request: new AbortController() };
  btn.setAttribute('aria-busy', 'true');
  soundBar.hidden = false;
  soundState.textContent = '正在合成…';
  const done = () => { if (playback === job) stopSpeech(); };
  function failed() {
    if (playback !== job) return;
    done();
    toast('朗读失败，请检查网络或设备的英语语音', '重试', () => speak(el, text, btn));
  }
  try {
    if (offline) throw Error();
    let data = audioCache.get(text);
    if (!data) {
      job.timeout = setTimeout(() => job.request.abort(), 15000);
      const res = await fetch('/api/tts', {
        method: 'POST', headers: {'Content-Type':'application/json'},
        body: JSON.stringify({text, module}), signal: job.request.signal
      });
      data = await res.json();
      if (data.device_only) offline = true;
      clearTimeout(job.timeout);
      if (!res.ok || !data.ok || !data.audio) throw Error();
      if (audioCache.size >= 24) audioCache.delete(audioCache.keys().next().value);
      audioCache.set(text, data);
    }
    if (playback !== job) return;
    const audio = job.audio = new Audio('data:audio/mpeg;base64,' + data.audio);
    audio.playbackRate = Number(speed.value);
    audio.onended = done;
    await audio.play();
    if (playback !== job) return;
    audio.onerror = failed;
    soundState.textContent = '正在朗读';
    // 按播放位置同步，变速或缓冲都不会让文字提前亮起。
    const words = el?.querySelectorAll('.w') || [];
    let i = 0;
    function tick() {
      if (playback !== job) return;
      while (words[i] && data.marks?.[i]?.offset_ms <= audio.currentTime * 1000) {
        job.lit?.classList.remove('lit');
        job.lit = words[i++];
        job.lit.classList.add('lit');
      }
      if (words[i]) job.frame = requestAnimationFrame(tick);
    }
    tick();
  } catch {
    if (playback !== job) return;
    clearTimeout(job.timeout);
    if (!window.speechSynthesis) return failed();
    soundState.textContent = '使用设备语音';
    const voice = job.voice = new SpeechSynthesisUtterance(text);
    if (offline || deviceOnly()) {
      const voices = speechSynthesis.getVoices().filter(v => v.localService && /^en[-_]/i.test(v.lang));
      if (!voices.length) { done(); return toast('没有可用的设备英语语音，已跳过联网朗读'); }
      voice.voice = voices.find(v => v.lang === 'en-US') || voices[0];
    }
    voice.lang = voice.voice?.lang || 'en-US';
    voice.rate = Number(speed.value);
    voice.onend = done;
    voice.onerror = failed;
    speechSynthesis.speak(voice);
  }
}
