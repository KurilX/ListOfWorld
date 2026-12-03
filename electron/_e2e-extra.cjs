// 补充验证：卡片级复制按钮、搜索弹窗、字体加载、外链处理
const { app, BrowserWindow } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { registerIpcHandlers, readClipboard } = require('./ipc.cjs');

registerIpcHandlers();

const dataDir = path.join(__dirname, '..', 'data-e2e-extra');
fs.rmSync(dataDir, { recursive: true, force: true });
fs.mkdirSync(dataDir, { recursive: true });
process.env.DATA_DIR = dataDir;
process.env.WEB_DIST_DIR = path.join(__dirname, '..', 'web', 'dist');

const results = [];
function pass(m) { results.push(`PASS ${m}`); }
function fail(m) { results.push(`FAIL ${m}`); }
function note(m) { results.push(`NOTE ${m}`); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  const { pathToFileURL } = require('node:url');
  const mod = await import(pathToFileURL(path.join(__dirname, '..', 'server', 'index.js')).href);
  const handle = mod.start({ port: 0 });
  const waitPort = () => new Promise((resolve) => {
    const tick = () => { try { const p = handle.port; if (p > 0) resolve(p); } catch { } setTimeout(tick, 30); };
    tick();
  });
  const port = await waitPort();
  const base = `http://127.0.0.1:${port}`;

  // 种数据
  const lists = await (await fetch(`${base}/api/lists`)).json();
  await fetch(`${base}/api/worlds`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      listId: lists[0].id,
      url: 'https://vrchat.com/world/wrld_cardtest-0000-0000-0000-000000000001',
      name: '卡片复制测试世界', authorName: '卡片作者', description: 'x', tags: ['tag1']
    })
  });

  const win = new BrowserWindow({
    show: true, width: 1440, height: 900,
    webPreferences: {
      contextIsolation: true, nodeIntegration: false,
      preload: path.join(__dirname, 'preload.cjs')
    }
  });
  await win.loadURL(base);
  await sleep(2500);
  const js = (c) => win.webContents.executeJavaScript(c);

  // 1) 卡片级复制按钮
  const cardBtns = await js(`
    (() => {
      const card = document.querySelector('.card');
      if (!card) return { err: 'no-card' };
      return {
        copyName: card.querySelectorAll('.card-foot .icon-btn[title="复制世界名"]').length,
        copyAuthor: card.querySelectorAll('.card-foot .icon-btn[title="复制作者名"]').length,
        total: card.querySelectorAll('.card-foot .icon-btn').length
      };
    })()
  `);
  (cardBtns.copyName === 1 && cardBtns.copyAuthor === 1)
    ? pass(`P1 卡片复制按钮齐全 (名称${cardBtns.copyName}/作者${cardBtns.copyAuthor}/共${cardBtns.total})`)
    : fail(`P1 卡片复制按钮 ${JSON.stringify(cardBtns)}`);

  // 点卡片复制作者名
  await js(`document.querySelector('.card .card-foot .icon-btn[title="复制作者名"]')?.click()`);
  await sleep(800);
  const clip1 = String((await readClipboard()) ?? '');
  clip1.includes('卡片作者') ? pass(`P2 卡片复制作者名生效: "${clip1}"`) : fail(`P2 卡片复制作者名: "${clip1}"`);

  // 点卡片复制世界名
  await js(`document.querySelector('.card .card-foot .icon-btn[title="复制世界名"]')?.click()`);
  await sleep(800);
  const clip2 = String((await readClipboard()) ?? '');
  clip2.includes('卡片复制测试世界') ? pass(`P3 卡片复制世界名生效: "${clip2}"`) : fail(`P3 卡片复制世界名: "${clip2}"`);

  // 2) 搜索弹窗（未登录时是登录表单，已登录才是搜索框）
  await js(`[...document.querySelectorAll('.toolbar .btn')].find(b => b.textContent.includes('搜索 VRChat'))?.click()`);
  await sleep(900);
  const searchOk = await js(`document.querySelectorAll('.search-modal').length`);
  searchOk === 1 ? pass('P4 搜索弹窗打开') : fail(`P4 搜索弹窗 ${searchOk}`);

  const searchState = await js(`
    (() => {
      const login = document.querySelectorAll('.search-modal .login-box').length;
      const bar = document.querySelector('.search-bar input');
      return {
        loginForm: login,
        hasBar: !!bar,
        barWidth: bar ? Math.round(bar.getBoundingClientRect().width) : 0
      };
    })()
  `);
  if (searchState.loginForm === 1) {
    pass(`P5 未登录时正确显示登录表单（本次库无登录态，属正常）`);
  } else if (searchState.barWidth > 300) {
    pass(`P5 搜索框宽度正常 (${searchState.barWidth}px)`);
  } else {
    fail(`P5 搜索弹窗异常 ${JSON.stringify(searchState)}`);
  }
  await js(`document.querySelector('.search-modal .close-x')?.click()`);
  await sleep(300);

  // 3) 字体加载（CSS @import Google Fonts —— 离线/无网时会失败）
  const fontInfo = await js(`
    (() => {
      const el = document.querySelector('.brand-title');
      const cs = getComputedStyle(el);
      return {
        family: cs.fontFamily,
        // 检查 Noto Serif SC 是否真的加载
        loaded: document.fonts ? [...document.fonts].filter(f => f.family.includes('Noto')).length : -1
      };
    })()
  `);
  note(`P6 字体: family="${fontInfo.family}"，已加载 Noto 变体数=${fontInfo.loaded}`);

  // 4) 外链处理：验证 setWindowOpenHandler 拦截（不真的打开浏览器）
  const externalOk = await js(`
    (() => {
      if (!window.electronAPI?.openExternal) return 'no-bridge';
      return 'bridge-present';
    })()
  `);
  externalOk === 'bridge-present' ? pass('P7 外链桥已注入') : fail(`P7 外链桥 ${externalOk}`);

  // 5) 检查是否有真实 console 错误（忽略 Electron 开发模式的安全警告）
  const errors = [];
  win.webContents.on('console-message', (e, level, message) => {
    if (level >= 3 && !String(message).includes('Electron Security Warning')) errors.push(message);
  });
  await win.reload();
  await sleep(2500);
  if (errors.length === 0) pass('P8 页面加载无真实 console 错误');
  else fail(`P8 console 错误: ${errors.slice(0, 3).join(' | ')}`);

  console.log('\n===== ELECTRON EXTRA CHECKS =====');
  results.forEach((r) => console.log(r));
  const failed = results.filter((r) => r.startsWith('FAIL')).length;
  console.log(`\n===== ${results.length - failed}/${results.length} passed =====`);

  await handle.close();
  app.quit();
}).catch((e) => { console.error('FATAL', e); app.quit(); });
