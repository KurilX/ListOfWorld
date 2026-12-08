// 捕获器：剪贴板 + 浏览器地址栏
// ---------------------------------------------------------------------------
// 需求来源：
//   · 剪贴板：VR 里按 Ctrl+V 不方便，希望复制了世界链接就自动弹窗问要不要导入
//   · 浏览器：在 VRChat 里点「在浏览器中打开」后会跳转到网页世界详情，
//     希望这个也能被捕获，并自动收进「当前查看的收藏夹子分组」
//
// 实现要点：
//   · 全部逻辑放在主进程：剪贴板走 electron clipboard（不受窗口焦点限制），
//     浏览器地址走一个常驻 PowerShell + UI Automation 的 worker（uia-url-worker.ps1）
//   · 主进程只负责「发现候选」，是否导入、导入到哪个分组由渲染进程弹窗确认
//   · 去重：同一个世界只提示一次（除非它被移出过库）；同一段剪贴板文本只提示一次
const { clipboard, app } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');

// 把 worker 脚本落成外部文件
// 打包后脚本在 app.asar 里，powershell 无法直接 -File 读 asar 内部路径，
// 所以首次使用时复制到临时目录再执行。开发态直接用仓库里的文件。
function resolveWorkerScript() {
  const src = path.join(__dirname, 'uia-url-worker.ps1');
  if (!src.includes('app.asar')) return src;
  const dir = path.join(app.getPath('temp'), 'listofworld-capture');
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, 'uia-url-worker.ps1');
  const stamp = path.join(dir, '.stamp');
  const srcMtime = (() => { try { return fs.statSync(src).mtimeMs; } catch { return 0; } })();
  const cached = (() => {
    try { return Number(fs.readFileSync(stamp, 'utf8')) || 0; } catch { return 0; }
  })();
  if (!fs.existsSync(dest) || cached !== srcMtime) {
    fs.copyFileSync(src, dest);
    fs.writeFileSync(stamp, String(srcMtime));
  }
  return dest;
}

const WORLD_ID_RE = /(?:wrld|world)_[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/;
const WORLD_ID_LOOSE_RE = /(?:wrld|world)_[\w-]+/;

function pickWorldId(text) {
  if (!text) return null;
  const m = String(text).match(WORLD_ID_RE) || String(text).match(WORLD_ID_LOOSE_RE);
  return m ? m[0] : null;
}

// 从浏览器地址里判断是不是「VRChat 世界页」，取出 worldId。
//
// 官网有两条不同的路径，实测都会遇到（2026-12-08 用 Chrome 历史核对）：
//   1. 世界详情页：/home/world/wrld_xxx、/home/world/wrld_xxx/info、/world/wrld_xxx
//   2. 启动实例页：/home/launch?worldId=wrld_xxx[&instanceId=...]
//      —— 在 VRChat 里点「在浏览器中打开」/官网的 Launch 按钮，落的是这条。
//      它的 worldId 在 query 里，只看 pathname 会永远取不到，这正是
//      「游戏里打开到网页但捕获不到」的直接原因。
// 兼容短链：vrch.at/wrld_xxx
function worldIdFromBrowserUrl(url) {
  if (!url) return null;
  let u = String(url).trim();
  if (!u) return null;
  // 地址栏有时不带协议
  if (!/^[a-z][a-z0-9+.-]*:/i.test(u)) u = 'https://' + u;
  let parsed;
  try { parsed = new URL(u); } catch { return null; }
  const host = parsed.hostname.toLowerCase();
  const isVrcSite = host === 'vrchat.com' || host.endsWith('.vrchat.com') || host === 'vrch.at';
  if (!isVrcSite) return null;

  const p = parsed.pathname;

  // 1) 详情页：/home/world/<id> 或 /world/<id>（后面可能跟 /info 之类）
  const m = p.match(/^\/home\/world\/((?:wrld|world)_[\w-]+)/i)
    || p.match(/^\/world\/((?:wrld|world)_[\w-]+)/i);
  if (m) return m[1];

  // 2) 启动实例页：/home/launch?worldId=<id>
  //    也有 hash 形态（/home/launch#?worldId=...），一并兜住。
  if (/^\/home\/launch\/?$/i.test(p)) {
    const qs = parsed.search || (parsed.hash.includes('?') ? parsed.hash.slice(parsed.hash.indexOf('?') + 1) : '');
    if (qs) {
      const q = new URLSearchParams(qs.startsWith('?') ? qs.slice(1) : qs);
      const wid = q.get('worldId') || q.get('id');
      if (wid) {
        const hit = String(wid).match(/(?:wrld|world)_[\w-]+/i);
        if (hit) return hit[0];
      }
    }
  }

  // 3) vrch.at/<id>
  if (host === 'vrch.at') {
    const m2 = p.match(/^\/((?:wrld|world)_[\w-]+)/i);
    if (m2) return m2[1];
  }
  return null;
}

// 剪贴板内容是不是「一次复制来的单个世界链接/ID」
// 注意：不能用「长度 < 40」这种限制——标准世界链接本身就有 60+ 字符
// （https://vrchat.com/world/wrld_xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx）。
// 正确判据：整段内容不含空白（说明就是一次复制的一个链接），且能解析出世界 ID。
function looksLikeWorldLink(text) {
  if (!text) return false;
  const t = String(text).trim();
  if (!t || t.length > 300) return false;
  if (/\s/.test(t)) return false; // 多行/整段文字不算，避免误报
  if (/^(?:wrld|world)_[\w-]+$/.test(t)) return true; // 裸 ID
  const id = worldIdFromBrowserUrl(t);
  if (id) return true;
  // 非官网域名但确实带 wrld_ ID 的链接（如 vrch.at 之外的短链服务）
  return /(?:wrld|world)_[\w-]/.test(t) && /^https?:\/\//i.test(t);
}

class CaptureManager {
  constructor({ getWindow, getSettings, log }) {
    this.getWindow = getWindow;          // () => BrowserWindow | null
    this.getSettings = getSettings;      // () => { enabled, clipboard, browser, autoImport, listId, groupId }
    this.log = log || (() => {});
    this.clipTimer = null;
    this.worker = null;
    this.workerReady = false;
    this.lastClipText = '';
    this.stopped = true;
    // 浏览器通道去重：同一个 worldId 只提示一次（换了世界/重开 App 才会再提示）
    this.seenBrowserIds = new Set();
  }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    // 记录启动瞬间的剪贴板内容：避免一开 App 就把之前复制的东西弹出来
    try { this.lastClipText = String(clipboard.readText() || ''); } catch { /* ignore */ }
    this.startClipboardWatch();
    this.startBrowserWatch();
  }

  stop() {
    this.stopped = true;
    if (this.clipTimer) { clearInterval(this.clipTimer); this.clipTimer = null; }
    if (this.worker) {
      try { this.worker.kill(); } catch { /* ignore */ }
      this.worker = null;
    }
  }

  // 设置变更后重启（比如用户改了开关）
  applySettings(settings) {
    const s = settings || {};
    const want = s.enabled !== false;
    if (!want) { this.stop(); return; }
    if (this.stopped) this.start();
    if (s.browser === false) this.stopBrowserWatch();
    else if (!this.worker) this.startBrowserWatch();
  }

  // ---------- 剪贴板 ----------
  startClipboardWatch() {
    if (this.clipTimer) return;
    this.clipTimer = setInterval(() => {
      const s = this.getSettings();
      if (!s || s.enabled === false || s.clipboard === false) return;
      let txt = '';
      try {
        const r = clipboard.readText();
        // Electron 45 的 readText 返回 Promise，兼容两种
        if (r && typeof r.then === 'function') { r.then((v) => this.onClipText(String(v || ''))); return; }
        txt = String(r || '');
      } catch { return; }
      this.onClipText(txt);
    }, 900);
  }

  onClipText(text) {
    if (!text || text === this.lastClipText) return;
    this.lastClipText = text;
    if (!looksLikeWorldLink(text)) return;
    const worldId = pickWorldId(text);
    if (!worldId) return;
    this.emit({ source: 'clipboard', worldId, raw: String(text).trim().slice(0, 300) });
  }

  // ---------- 浏览器地址栏 ----------
  startBrowserWatch() {
    if (this.worker) return;
    let script;
    try {
      script = resolveWorkerScript();
    } catch (err) {
      this.log('uia worker script unavailable: ' + err.message);
      return;
    }
    let child;
    try {
      child = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      });
    } catch (err) {
      this.log('uia worker spawn failed: ' + err.message);
      return;
    }
    this.worker = child;
    this.workerReady = false;
    let buf = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buf += chunk;
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() || '';
      for (const line of lines) {
        const text = line.trim();
        if (!text) continue;
        if (text.startsWith('READY')) { this.workerReady = true; continue; }
        if (text.startsWith('WARM')) {
          // 预热结束：之前已经开着的页面只记录不提示，避免一启动就弹窗。
          this.log('browser watch warmed');
          continue;
        }
        if (text.startsWith('ERR|')) { this.log('uia worker: ' + text.slice(4)); continue; }
        if (!text.startsWith('URL|')) continue;

        const s = this.getSettings();
        if (!s || s.enabled === false || s.browser === false) continue;
        const rawUrl = text.slice(4).trim();
        const worldId = worldIdFromBrowserUrl(rawUrl);
        if (!worldId) continue;

        // 同一世界在多个标签/窗口里反复出现时只提示一次，
        // 否则用户每刷一次 VRChat 页面就会再弹一次询问。
        const dedupeKey = `${worldId}`;
        if (this.seenBrowserIds.has(dedupeKey)) continue;
        this.seenBrowserIds.add(dedupeKey);

        this.emit({ source: 'browser', worldId, raw: rawUrl.slice(0, 300) });
      }
    });
    child.stderr.on('data', () => { /* PowerShell 的噪音忽略 */ });
    child.on('error', () => { this.worker = null; });
    child.on('exit', () => { this.worker = null; });
    this.log('browser watch started');
  }

  stopBrowserWatch() {
    if (!this.worker) return;
    try { this.worker.kill(); } catch { /* ignore */ }
    this.worker = null;
  }

  emit(payload) {
    const win = this.getWindow();
    if (!win || win.isDestroyed()) return;
    this.log(`capture ${payload.source} ${payload.worldId}`);
    try {
      win.webContents.send('capture:candidate', payload);
      // 窗口在后台时提醒一下（不抢焦点，只闪任务栏）
      if (!win.isFocused()) win.flashFrame(true);
    } catch { /* ignore */ }
  }
}

module.exports = { CaptureManager, worldIdFromBrowserUrl, pickWorldId, looksLikeWorldLink };
