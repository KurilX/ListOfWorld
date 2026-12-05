// 真实数据回归：用用户实际库（407 条 / 7 个分组）跑一遍关键界面
const { app, BrowserWindow } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const realDb = 'C:/Users/30508/AppData/Roaming/vrchat-world-collection/data/db.json';
const dataDir = path.join(__dirname, '..', 'data-real');
fs.rmSync(dataDir, { recursive: true, force: true });
fs.mkdirSync(dataDir, { recursive: true });
fs.copyFileSync(realDb, path.join(dataDir, 'db.json'));
// 去掉会话凭据，避免把真实 cookie 带到测试进程
const db = JSON.parse(fs.readFileSync(path.join(dataDir, 'db.json'), 'utf8'));
if (db.settings) db.settings.vrchat = null;
fs.writeFileSync(path.join(dataDir, 'db.json'), JSON.stringify(db, null, 2));
process.env.DATA_DIR = dataDir;
process.env.WEB_DIST_DIR = path.join(__dirname, '..', 'web', 'dist');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const pass = (m) => { results.push('PASS ' + m); console.log('PASS', m); };
const fail = (m) => { results.push('FAIL ' + m); console.log('FAIL', m); };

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

  const win = new BrowserWindow({ width: 1440, height: 900, show: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, preload: path.join(__dirname, 'preload.cjs') } });
  await win.loadURL(base);
  for (let i = 0; i < 60; i += 1) {
    const ready = await win.webContents.executeJavaScript(`!document.querySelector('.content')?.innerText?.includes('加载中')`).catch(() => false);
    if (ready) break;
    await sleep(250);
  }
  await sleep(800);
  const js = (c) => win.webContents.executeJavaScript(c);

  const st = await js(`({
    cards: document.querySelectorAll('.card').length,
    total: document.querySelector('.nav-item .count')?.textContent,
    pages: document.querySelector('.section-count')?.innerText,
    toolbarSels: document.querySelectorAll('.toolbar .sel').length
  })`);
  console.log('state:', JSON.stringify(st));
  (st.cards > 0 && st.toolbarSels === 2 && Number(st.total) > 100)
    ? pass(`真实数据渲染正常：${st.total} 条 / 本页 ${st.cards} 张卡片 / ${st.pages}`)
    : fail(`真实数据异常 ${JSON.stringify(st)}`);

  // 展开列表后看分组数（侧栏默认收起，必须先点列表）
  await js(`document.querySelectorAll('.nav-tree .nav-main')[0].click()`);
  await sleep(700);
  const groupCount = await js(`document.querySelectorAll('.nav-subitem').length`);
  groupCount >= 7 ? pass(`侧栏展开后有 ${groupCount} 个分组项（含「未分组」）`) : fail(`分组项 ${groupCount}`);

  // 进入某个具体分组，打开导入弹窗，检查下拉默认值 = 该分组
  const groupName = await js(`document.querySelectorAll('.nav-subitem')[1]?.querySelector('.nav-submain .label')?.textContent?.trim()`);
  await js(`document.querySelectorAll('.nav-subitem')[1]?.querySelector('.nav-submain')?.click()`);
  await sleep(800);

  await js(`[...document.querySelectorAll('.toolbar .btn')].find(b => b.textContent.includes('导入'))?.click()`);
  await sleep(1000);
  const modalSt = await js(`(() => {
    const sels = document.querySelectorAll('.import-modal .sel');
    return { n: sels.length, gText: sels[1]?.textContent?.trim(), gVal: sels[1]?.dataset.selectValue };
  })()`);
  (groupName && modalSt.gText && modalSt.gText === groupName)
    ? pass(`导入弹窗默认分组跟随视图：「${modalSt.gText}」`)
    : fail(`默认分组不对 group=${JSON.stringify(groupName)} modal=${JSON.stringify(modalSt)}`);

  // 展开下拉（7 个分组 + 未分组 = 8 项），检查全部可见且可点
  await js(`document.querySelectorAll('.import-modal .sel')[1].click()`);
  await sleep(400);
  const pop = await js(`(() => {
    const el = document.querySelector('.sel-pop');
    if (!el) return { open: false };
    const r = el.getBoundingClientRect();
    return { open: true, n: el.querySelectorAll('.sel-opt').length, h: Math.round(r.height),
             inViewport: r.top >= 0 && r.bottom <= window.innerHeight,
             opts: [...el.querySelectorAll('.sel-opt')].map(e => e.textContent.trim()) };
  })()`);
  (pop.open && pop.n >= 8 && pop.inViewport)
    ? pass(`真实分组下拉可展开且完整在视口内（${pop.n} 项，高度 ${pop.h}px）`)
    : fail(`下拉异常 ${JSON.stringify(pop)}`);

  // 选中最后一项，确认值真的变了
  const picked = await js(`(() => {
    const opts = [...document.querySelectorAll('.sel-pop .sel-opt')];
    const last = opts[opts.length - 1];
    if (!last) return null;
    const label = last.textContent.trim();
    last.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    return label;
  })()`);
  await sleep(400);
  const after = await js(`document.querySelectorAll('.import-modal .sel')[1].textContent.trim()`);
  (picked && after && picked === after)
    ? pass(`能选中最后一项「${picked}」并回写`) : fail(`选中失败 picked=${picked} after=${after}`);

  await js(`document.querySelector('.import-modal .modal-foot .btn')?.click()`);
  await sleep(400);

  // 设置面板在真实数据下也能开
  await js(`document.querySelector('.settings-entry')?.click()`);
  await sleep(900);
  const setOk = await js(`document.querySelectorAll('.settings-modal .set-row').length`);
  setOk >= 5 ? pass(`设置面板正常（${setOk} 个选项）`) : fail(`设置面板 ${setOk}`);
  await js(`document.querySelector('.settings-modal .close-x')?.click()`);

  const failed = results.filter((r) => r.startsWith('FAIL'));
  console.log(`\n===== 真实数据回归 ${results.length - failed.length}/${results.length} =====`);
  await handle.close();
  app.quit();
}).catch((e) => { console.error('REAL FATAL', e); app.quit(); });
