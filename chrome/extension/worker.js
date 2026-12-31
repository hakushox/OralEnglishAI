// 仅接受本扩展在普通网页顶层创建的连接。页面不能指定进程、网址或模型接口。
const host = 'com.speaknatural.reader';
chrome.runtime.onConnect.addListener(client => {
  const s = client.sender;
  if (s.id !== chrome.runtime.id || !s.tab || s.frameId !== 0 ||
      !/^https?:/.test(s.url) || client.name !== 'reader') {
    client.disconnect();
    return;
  }
  let channel, timer, busy = false;
  function close() {
    clearTimeout(timer);
    channel?.disconnect();
    channel = null;
  }
  client.onDisconnect.addListener(close);
  client.onMessage.addListener(request => {
    if (busy || !['local','follow','cloud'].includes(request.mode) || !Array.isArray(request.texts)) return;
    clearTimeout(timer);
    if (!channel) {
      channel = chrome.runtime.connectNative(host);
      channel.onDisconnect.addListener(() => {
        void chrome.runtime.lastError;
        channel = null;
        if (busy) client.postMessage({error:'翻译组件未连接，请检查本机注册和 Chrome 文件访问权限'});
        busy = false;
      });
      channel.onMessage.addListener(response => {
        clearTimeout(timer);
        busy = false;
        client.postMessage(response);
        // 获准的云端客户端只在本次阅读中复用。无凭据或本地模式空闲后释放。
        if (!response.holdSession) timer = setTimeout(close, 20000);
      });
    }
    busy = true;
    channel.postMessage(request);
    timer = setTimeout(() => {
      close();
      busy = false;
      client.postMessage({error:'翻译超时，请检查模型或网络后重试'});
    }, 100000);
  });
});
