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

  ipcMain.handle('app:read-text', async () => {
    try {
      const text = await readClipboard();
      return { ok: true, text: String(text ?? '') };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle('app:open-external', async (_e, url) => {
    try {
      const raw = String(url);
      const u = new URL(raw);
      // vrchat: 是「在 VRChat 里打开世界」的自定义协议（官网同样用法），
      // 其它自定义协议一律拒绝，避免被前端当成任意命令执行器。
      if (u.protocol !== 'http:' && u.protocol !== 'https:' && u.protocol !== 'vrchat:') {
        return { ok: false, error: '不支持的链接协议' };
      }
      await shell.openExternal(raw);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  // 「在 VRChat 里打开世界」：先试自定义协议；失败时返回错误让前端给出可操作提示
  ipcMain.handle('app:launch-vrchat', async (_e, launchUrl) => {
    try {
      const raw = String(launchUrl);
      if (!/^vrchat:\/\/launch\?/i.test(raw)) {
        return { ok: false, error: '不是有效的 VRChat 启动链接' };
      }
      await shell.openExternal(raw);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  // 打开日志目录（资源管理器）。路径由主进程按环境变量计算，渲染进程不能任意指定，
  // 防止被前端传任意路径造成越权打开。
  ipcMain.handle('app:open-log-dir', async (_e, hint) => {
    try {
      const dir = resolveLogDir();
      if (!dir) return { ok: false, error: '日志目录未初始化' };
      await shell.openPath(dir);
      return { ok: true, dir };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  // 读取日志尾部（供「查看日志」用，不改动文件）
  ipcMain.handle('app:read-log-tail', async (_e, lines = 200) => {
    try {
      const info = resolveLogFile();
      if (!info) return { ok: false, error: '暂无日志文件' };
      const fs = require('node:fs');
      const all = fs.readFileSync(info.file, 'utf8').trim().split('\n');
      const n = Math.min(Math.max(Number(lines) || 200, 1), 2000);
      return { ok: true, file: info.file, dir: info.dir, total: all.length, lines: all.slice(-n) };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });
}

// 日志目录解析（与 server/logger.js 保持一致：安装目录/logs → 非系统盘 → 数据目录）
function resolveLogDir() {
  const fs = require('node:fs');
  const path = require('node:path');
  const isOnSystemDrive = (p) => /^[cC]:/.test(path.parse(path.resolve(p)).root);
  const candidates = [];
  if (process.env.LOG_DIR) candidates.push(process.env.LOG_DIR);
  // 与 server/logger.js 一致：安装目录在非 C 盘才优先用；在 C 盘则优先非系统盘
  if (process.env.APP_EXE_DIR && !isOnSystemDrive(process.env.APP_EXE_DIR)) {
    candidates.push(path.join(process.env.APP_EXE_DIR, 'logs'));
  }
  for (const d of ['D:', 'E:', 'F:', 'G:']) {
    if (fs.existsSync(d + path.sep)) candidates.push(path.join(d, 'ListOfWorld-Logs'));
  }
  if (process.env.APP_EXE_DIR) candidates.push(path.join(process.env.APP_EXE_DIR, 'logs'));
  if (process.env.DATA_DIR) candidates.push(path.join(process.env.DATA_DIR, 'logs'));

  for (const c of candidates) {
    try {
      fs.mkdirSync(c, { recursive: true });
      const probe = path.join(c, '.write-probe');
      fs.writeFileSync(probe, 'ok');
      fs.unlinkSync(probe);
      return c;
    } catch { /* 试下一个 */ }
  }
  return process.env.DATA_DIR ? path.join(process.env.DATA_DIR, 'logs') : null;
}

function resolveLogFile() {
  const fs = require('node:fs');
  const path = require('node:path');
  const dir = resolveLogDir();
  if (!dir) return null;
  try {
    const files = fs.readdirSync(dir)
      .filter((f) => f.endsWith('.jsonl'))
      .map((f) => ({ f, m: fs.statSync(path.join(dir, f)).mtimeMs }))
      .sort((a, b) => b.m - a.m);
    if (!files.length) return null;
    return { dir, file: path.join(dir, files[0].f) };
  } catch {
    return null;
  }
}

module.exports = { registerIpcHandlers, writeClipboard, readClipboard };
