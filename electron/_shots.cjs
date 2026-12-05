// 视觉核验：把关键界面截成图，人工看一眼
const { app, BrowserWindow, clipboard } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');

const dataDir = path.join(__dirname, '..', 'data-shots');
fs.rmSync(dataDir, { recursive: true, force: true });
fs.mkdirSync(dataDir, { recursive: true });
process.env.DATA_DIR = dataDir;
process.env.WEB_DIST_DIR = path.join(__dirname, '..', 'web', 'dist');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const OUT = path.join(__dirname, '..', 'docs');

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
  const base = `http://127.0.0.1:${port}`;
  const api = async (m, p, b) => {
    const r = await fetch(base + p, { method: m, headers: b ? { 'Content-Type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined });
    return r.json();
  };

  const lists = await api('GET', '/api/lists');
  const listId = lists[0].id;
  const g1 = await api('POST', `/api/lists/${listId}/groups`, { name: '游戏' });
  const g2 = await api('POST', `/api/lists/${listId}/groups`, { name: '音乐' });
  await api('POST', `/api/lists/${listId}/groups`, { name: '独特功能' });

  // 用真实世界做样例数据（抓取可能失败，但名称已给定）
  const seeds = [
    ['wrld_bff19df9-9b51-4444-809e-c4ad080c0ee0', 'MiNiLAND', '小世界，适合拍照'],
    ['wrld_7e2e6fc6-0a0b-4665-a5f8-0ce67cbd52d8', '星降る海 - Particle Live', '粒子演出'],
    ['wrld_c29f286a-85db-48b5-a6f6-8007c5fb2693', 'Utopiosphere：理想郷の檻', '氛围向']
  ];
  for (let i = 0; i < seeds.length; i += 1) {
    const [wid, name, desc] = seeds[i];
    await api('POST', '/api/worlds', {
      listId, groupId: i === 0 ? g1.id : (i === 1 ? g2.id : null),
      url: `https://vrchat.com/world/${wid}`, name, description: desc,
      authorName: 'author' + i, capacity: 32,
      tags: ['chill', 'music']
    });
  }

  const win = new BrowserWindow({
    width: 1440, height: 900, show: true, x: 20, y: 20,
    webPreferences: { contextIsolation: true, nodeIntegration: false, preload: path.join(__dirname, 'preload.cjs') }
  });
  await win.loadURL(base);
  await sleep(3000);
  win.focus();
  await sleep(500);
  const js = (c) => win.webContents.executeJavaScript(c);
  const shot = async (name) => {
    const img = await win.webContents.capturePage();
    fs.writeFileSync(path.join(OUT, name), img.toPNG());
    console.log('shot', name);
  };

  // 1) 主界面
  await shot('shot-main.png');

  // 2) 导入弹窗 + 展开子分组下拉（BUG 修复的可视证明）
  await js(`[...document.querySelectorAll('.toolbar .btn')].find(b => b.textContent.includes('导入'))?.click()`);
  await sleep(900);
  await js(`document.querySelectorAll('.import-modal .sel')[1].click()`);
  await sleep(500);
  await shot('shot-import-dropdown.png');
  await win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
  await win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
  await sleep(300);

  // 3) 粘贴剪贴板按钮
  clipboard.writeText('https://vrchat.com/world/wrld_4432ea9b-729c-46e3-8eaf-846aa0a37fdd');
  await sleep(300);
  await js(`[...document.querySelectorAll('.import-modal .btn')].find(b => b.textContent.includes('粘贴剪贴板'))?.click()`);
  await sleep(1000);
  await shot('shot-import-paste.png');
  await js(`document.querySelector('.import-modal .modal-foot .btn')?.click()`);
  await sleep(500);

  // 4) 设置面板
  await js(`document.querySelector('.settings-entry')?.click()`);
  await sleep(1000);
  await shot('shot-settings.png');
  await js(`document.querySelector('.settings-modal .close-x')?.click()`);
  await sleep(400);

  // 5) 详情弹窗（含「在 VRChat 中打开」）
  await js(`document.querySelector('.card .cover')?.click()`);
  await sleep(900);
  await shot('shot-detail.png');
  await js(`document.querySelector('.detail-modal .close-x')?.click()`);
  await sleep(400);

  // 6) 捕获询问弹窗
  const { CaptureManager } = require('./capture.cjs');
  const cap = new CaptureManager({ getWindow: () => win, getSettings: () => ({ enabled: true, clipboard: true, browser: true }), log: () => {} });
  cap.emit({ source: 'browser', worldId: 'wrld_bff19df9-9b51-4444-809e-c4ad080c0ee0', raw: '' });
  await sleep(2500);
  await shot('shot-capture-prompt.png');

  await handle.close();
  app.quit();
}).catch((e) => { console.error('SHOT FATAL', e); app.quit(); });
