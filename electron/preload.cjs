// Electron 预加载脚本：把主进程能力安全地暴露给渲染进程
// 关键用途：
// 1) 剪贴板：浏览器版 navigator.clipboard 在窗口未聚焦时会抛 NotAllowedError，
//    主进程 clipboard 模块不受焦点影响
// 2) 外部链接 / 日志目录：走主进程更可控
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  // 复制文本到系统剪贴板，返回是否成功
  copyText: (text) => ipcRenderer.invoke('app:copy-text', String(text)),
  // 读取系统剪贴板（VR 里按 Ctrl+V 不便，供「粘贴剪贴板」按钮用）
  readText: () => ipcRenderer.invoke('app:read-text'),
  // 让主进程打开外部链接（比 window.open 更可控）
  openExternal: (url) => ipcRenderer.invoke('app:open-external', String(url)),
  // 用 vrchat:// 协议把游戏拉起来并直接进世界
  launchVrchat: (url) => ipcRenderer.invoke('app:launch-vrchat', String(url)),
  // 打开日志所在文件夹（路径由主进程计算，前端不能指定任意路径）
  openLogDir: () => ipcRenderer.invoke('app:open-log-dir'),
  // 读取日志尾部若干行
  readLogTail: (lines) => ipcRenderer.invoke('app:read-log-tail', lines),
  // 订阅「捕获到世界链接」事件（剪贴板 / 浏览器地址栏）
  onCaptureCandidate: (cb) => {
    const handler = (_e, payload) => { try { cb(payload); } catch { /* 渲染层异常不影响主进程 */ } };
    ipcRenderer.on('capture:candidate', handler);
    return () => ipcRenderer.removeListener('capture:candidate', handler);
  },
  // 捕获设置变了：让主进程按新开关启动/停止监听
  applyCaptureSettings: (settings) => ipcRenderer.invoke('app:capture-settings', settings),
  // SteamVR 联动：读取/切换随 SteamVR 自启、同步随 SteamVR 退出关闭开关
  getSteamVrStatus: () => ipcRenderer.invoke('app:steamvr-status'),
  setSteamVrAutoLaunch: (enabled) => ipcRenderer.invoke('app:steamvr-autolaunch', Boolean(enabled)),
  applySteamVrSettings: (settings) => ipcRenderer.invoke('app:steamvr-settings', settings),
  // 是否是 Electron 环境（前端可据此选择实现）
  isElectron: true
});
