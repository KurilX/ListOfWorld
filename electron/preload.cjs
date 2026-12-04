// Electron 预加载脚本：把主进程能力安全地暴露给渲染进程
// 关键用途：
// 1) 剪贴板：浏览器版 navigator.clipboard 在窗口未聚焦时会抛 NotAllowedError，
//    主进程 clipboard 模块不受焦点影响
// 2) 外部链接 / 日志目录：走主进程更可控
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  // 复制文本到系统剪贴板，返回是否成功
  copyText: (text) => ipcRenderer.invoke('app:copy-text', String(text)),
  // 让主进程打开外部链接（比 window.open 更可控）
  openExternal: (url) => ipcRenderer.invoke('app:open-external', String(url)),
  // 打开日志所在文件夹（路径由主进程计算，前端不能指定任意路径）
  openLogDir: () => ipcRenderer.invoke('app:open-log-dir'),
  // 读取日志尾部若干行
  readLogTail: (lines) => ipcRenderer.invoke('app:read-log-tail', lines),
  // 是否是 Electron 环境（前端可据此选择实现）
  isElectron: true
});
