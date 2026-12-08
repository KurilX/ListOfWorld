// Full browser-capture chain with the REAL worker + real CaptureManager:
//   warm up -> open /home/launch in an isolated Chrome profile ->
//   CaptureManager must emit a `browser` candidate with the right worldId.
// Uses a throwaway profile so the user's Chrome and the running VRChat are untouched.
const { app, BrowserWindow } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { execFileSync, spawn } = require('node:child_process');

process.env.ELECTRON_DISABLE_SECURITY_WARNINGS = '1';

const dataDir = path.join(__dirname, '..', 'data-capture-e2e');
fs.rmSync(dataDir, { recursive: true, force: true });
fs.mkdirSync(dataDir, { recursive: true });
process.env.DATA_DIR = dataDir;
process.env.WEB_DIST_DIR = path.join(__dirname, '..', 'web', 'dist');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const WID = 'wrld_bff19df9-9b51-4444-809e-c4ad080c0ee0';
const LAUNCH_URL = `https://vrchat.com/home/launch?worldId=${WID}`;

app.whenReady().then(async () => {
  const { ipcMain } = require('electron');
  const { registerIpcHandlers } = require('./ipc.cjs');
  registerIpcHandlers();
  ipcMain.handle('app:capture-settings', () => ({ ok: true }));

  const { pathToFileURL } = require('node:url');
  const mod = await import(pathToFileURL(path.join(__dirname, '..', 'server', 'index.js')).href);
  const handle = mod.start({ port: 0 });
  const waitPort = () => new Promise((res) => { const t = () => { try { const p = handle.port; if (p > 0) return res(p); } catch { } setTimeout(t, 20); }; t(); });
  const port = await waitPort();

  const win = new BrowserWindow({
    width: 900, height: 620, show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, preload: path.join(__dirname, 'preload.cjs') }
  });
  await win.loadURL(`http://127.0.0.1:${port}`);

  const { CaptureManager } = require('./capture.cjs');
  const events = [];
  const cm = new CaptureManager({
    getWindow: () => win,
    getSettings: () => ({ enabled: true, clipboard: false, browser: true, autoImport: false }),
    log: (m) => { if (/browser|capture|worker/i.test(m)) console.log('[capture]', m); }
  });

  // Collect what the renderer would receive.
  win.webContents.on('ipc-message', (_e, ch, payload) => {
    if (ch === 'capture:candidate') events.push(payload);
  });
  // Router-less: funnel through the same emit() path the app uses.
  const origEmit = cm.emit.bind(cm);
  cm.emit = (p) => { events.push(p); origEmit(p); };

  cm.startBrowserWatch();
  console.log('waiting for warm-up…');
  await sleep(6000);

  const beforeWarm = events.length;
  console.log('events after warm:', beforeWarm);

  const chrome = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe')
  ].find((p) => p && fs.existsSync(p));
  if (!chrome) { console.log('FAIL no chrome binary'); cm.stop(); app.exit(1); return; }

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'low-e2e-'));
  const proc = spawn(chrome, [
    `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
    '--window-position=60,60', '--window-size=880,560', LAUNCH_URL
  ], { stdio: 'ignore' });

  await sleep(12000);

  const browserEvents = events.filter((e) => e.source === 'browser');
  console.log('\nemitted browser events:', JSON.stringify(browserEvents, null, 1));

  const hit = browserEvents.find((e) => e.worldId === WID);
  console.log(hit ? 'CHAIN_OK' : 'CHAIN_MISS');

  try { execFileSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { }
  cm.stop();
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch { }
  await handle.close();
  app.exit(hit ? 0 : 1);
}).catch((e) => { console.error('FATAL', e); app.exit(1); });
