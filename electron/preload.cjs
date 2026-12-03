// Electron 预加载脚本：把主进程能力安全地暴露给渲染进程
// 关键用途：剪贴板。浏览器版用 navigator.clipboard 即可，但 Electron 里
// 该 API 在窗口未聚焦时会抛 NotAllowedError（"Document is not focused"），
// 而主进程的 clipboard 模块永远可用且不受焦点影响。
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  // 复制文本到系统剪贴板，返回是否成功
  copyText: (text) => ipcRenderer.invoke('app:copy-text', String(text)),
  // 让主进程打开外部链接（比 window.open 更可控）
  openExternal: (url) => ipcRenderer.invoke('app:open-external', String(url)),
  // 是否是 Electron 环境（前端可据此选择实现）
  isElectron: true
});
