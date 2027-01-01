// 只在用户授权的普通网页顶层显示，启动时不扫描正文。
globalThis.showReadingOwl();
window.addEventListener('pageshow',e=>{if(e.persisted)globalThis.showReadingOwl();});
