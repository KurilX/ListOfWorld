// 主进程 IPC 处理：剪贴板 / 外部链接
// 抽成独立模块，供 main.cjs 与 E2E 脚本共用，避免两处重复实现
const { ipcMain, clipboard, shell } = require('electron');

// 注意：Electron 45 的 clipboard.writeText/readText 返回 Promise（新版改成异步了）。
// 不 await 会导致写入未落盘、读取拿到 "[object Promise]"。
async function writeClipboard(text) {
  const r = clipboard.writeText(String(text ?? ''));
  if (r && typeof r.then === 'function') await r;
}

async function readClipboard() {
  const r = clipboard.readText();
  return r && typeof r.then === 'function' ? await r : r;
}

function registerIpcHandlers() {
  // 渲染进程的 navigator.clipboard 在窗口未聚焦时会抛 NotAllowedError（Document is not focused），
  // 主进程 clipboard 模块不受此限制
  ipcMain.handle('app:copy-text', async (_e, text) => {
    try {
      await writeClipboard(text);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle('app:open-external', async (_e, url) => {
    try {
      const u = new URL(String(url));
      if (u.protocol !== 'http:' && u.protocol !== 'https:') {
        return { ok: false, error: '不支持的链接协议' };
      }
      await shell.openExternal(u.href);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });
}

module.exports = { registerIpcHandlers, writeClipboard, readClipboard };
