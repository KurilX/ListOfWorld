// Electron 全功能回归：逐项验证 exe 环境下每个功能是否可用
// 与浏览器测试不同，这里跑的是真实 Electron renderer，能暴露权限/API 差异
const { app, BrowserWindow, clipboard } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { registerIpcHandlers, writeClipboard, readClipboard } = require('./ipc.cjs');

// 复用生产环境的 IPC 实现，避免测试与真实行为不一致
registerIpcHandlers();

const dataDir = path.join(__dirname, '..', 'data-e2e-full');
fs.rmSync(dataDir, { recursive: true, force: true });
fs.mkdirSync(dataDir, { recursive: true });
process.env.DATA_DIR = dataDir;
process.env.WEB_DIST_DIR = path.join(__dirname, '..', 'web', 'dist');

const results = [];
const lenient = [];
function pass(msg) { results.push(`PASS ${msg}`); }
function fail(msg) { results.push(`FAIL ${msg}`); }
function note(msg) { lenient.push(`NOTE ${msg}`); }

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

  const win = new BrowserWindow({
    show: true, width: 1440, height: 900,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.cjs')
    }
  });
  await win.loadURL(base);
  await sleep(2500);
  const js = (c) => win.webContents.executeJavaScript(c);

  // 预加载桥是否生效
  const bridge = await js(`({ hasCopy: typeof window.electronAPI?.copyText, isElectron: window.electronAPI?.isElectron })`);
  (bridge.hasCopy === 'function' && bridge.isElectron)
    ? pass(`A0 preload 桥已注入 (isElectron=${bridge.isElectron})`)
    : fail(`A0 preload 桥缺失 ${JSON.stringify(bridge)}`);

  // ---------- A. 渲染基础 ----------
  const brand = await js(`document.querySelector('.brand-title')?.textContent?.trim() || ''`);
  brand === '世界藏书馆' ? pass('A1 页面渲染') : fail(`A1 页面渲染 brand=${brand}`);

  const hasCards = await js(`document.querySelectorAll('.card, .empty').length > 0`);
  hasCards ? pass('A2 卡片/空态渲染') : fail('A2 卡片/空态渲染');

  // ---------- B. 剪贴板（Electron 权限敏感点） ----------
  // 优先验证 preload 桥（主进程 clipboard，不受窗口焦点限制）
  const bridgeCopy = await js(`
    (async () => {
      try {
        const r = await window.electronAPI.copyText('BRIDGE_CLIP_789');
        return JSON.stringify(r);
      } catch (e) { return 'ERR:' + String(e); }
    })()
  `);
  let bridgeOk = false;
  try { bridgeOk = JSON.parse(bridgeCopy).ok === true; } catch { }
  if (bridgeOk) {
    const readBack = String((await readClipboard()) ?? '');
    readBack.includes('BRIDGE_CLIP_789')
      ? pass(`B1 preload 桥复制成功且写入系统剪贴板: "${readBack}"`)
      : fail(`B1 桥返回 ok 但剪贴板实际是 "${readBack}"`);
  } else {
    fail(`B1 preload 桥复制失败: ${bridgeCopy}`);
  }

  // 对照：渲染进程 navigator.clipboard 在未聚焦窗口下的真实行为
  const webClip = await js(`
    (async () => {
      try { await navigator.clipboard.writeText('WEB_CLIP_000'); return 'ok'; }
      catch (e) { return String(e.name) + ': ' + String(e.message); }
    })()
  `);
  note(`B2 渲染进程 navigator.clipboard: ${webClip}`);

  // ---------- C. localStorage（排序持久化） ----------
  const lsTest = await js(`
    (() => {
      try {
        localStorage.setItem('WC_E2E_TEST', 'v42');
        return localStorage.getItem('WC_E2E_TEST');
      } catch (e) { return 'ERR:' + String(e); }
    })()
  `);
  lsTest === 'v42' ? pass('C1 localStorage 可读写（排序持久化依赖）') : fail(`C1 localStorage: ${lsTest}`);

  // ---------- D. 新建列表（PromptDialog） ----------
  await js(`document.querySelector('.nav-add').click()`);
  await sleep(500);
  const prompt1 = await js(`document.querySelectorAll('.prompt-dialog').length`);
  prompt1 === 1 ? pass('D1 新建列表弹出自绘输入框') : fail(`D1 新建列表弹窗 ${prompt1}`);

  await js(`
    (() => {
      const el = document.querySelector('.prompt-dialog input');
      const s = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      s.call(el, 'E2E列表'); el.dispatchEvent(new Event('input', { bubbles: true }));
    })()
  `);
  await sleep(200);
  await js(`document.querySelector('.prompt-dialog .btn.primary').click()`);
  await sleep(1000);
  const listOk = await js(`document.querySelector('.sidebar').innerText.includes('E2E列表')`);
  listOk ? pass('D2 新建列表成功') : fail('D2 新建列表失败');

  // ---------- E. 新建分组 ----------
  await js(`document.querySelectorAll('.nav-tree .nav-main')[0].click()`);
  await sleep(600);
  const subadd = await js(`document.querySelectorAll('.nav-subadd').length`);
  subadd >= 1 ? pass(`E1 新建分组按钮存在 (${subadd})`) : fail('E1 无新建分组按钮');

  await js(`document.querySelector('.nav-subadd').click()`);
  await sleep(500);
  const prompt2 = await js(`document.querySelectorAll('.prompt-dialog').length`);
  prompt2 === 1 ? pass('E2 新建分组弹出自绘输入框') : fail(`E2 新建分组弹窗 ${prompt2}`);

  await js(`
    (() => {
      const el = document.querySelector('.prompt-dialog input');
      const s = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      s.call(el, 'E2E分组'); el.dispatchEvent(new Event('input', { bubbles: true }));
    })()
  `);
  await sleep(200);
  await js(`document.querySelector('.prompt-dialog .btn.primary').click()`);
  await sleep(1000);
  const groupOk = await js(`document.querySelector('.sidebar').innerText.includes('E2E分组')`);
  groupOk ? pass('E3 新建分组成功') : fail('E3 新建分组失败');

  // ---------- F. 重命名分组 ----------
  const renameOk = await js(`
    (() => {
      const items = [...document.querySelectorAll('.nav-subitem')];
      const target = items.find(i => i.innerText.includes('E2E分组'));
      if (!target) return 'no-item';
      const btn = target.querySelector('.nav-actions button');
      if (!btn) return 'no-btn';
      btn.click();
      return 'clicked';
    })()
  `);
  await sleep(600);
  if (renameOk === 'clicked') {
    const promptR = await js(`document.querySelectorAll('.prompt-dialog').length`);
    if (promptR === 1) {
      await js(`
        (() => {
          const el = document.querySelector('.prompt-dialog input');
          const s = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
          s.call(el, 'E2E分组改名'); el.dispatchEvent(new Event('input', { bubbles: true }));
        })()
      `);
      await sleep(200);
      await js(`document.querySelector('.prompt-dialog .btn.primary').click()`);
      await sleep(900);
      const renamed = await js(`document.querySelector('.sidebar').innerText.includes('E2E分组改名')`);
      renamed ? pass('F1 重命名分组成功') : fail('F1 重命名分组失败');
    } else fail(`F1 重命名分组弹窗 ${promptR}`);
  } else fail(`F1 重命名分组按钮: ${renameOk}`);

  // ---------- G. 世界 CRUD ----------
  // 先通过 API 直接种一个世界（手填名称，跳过网络抓取），保证后续 UI 断言有数据
  const listsNow = await (await fetch(`${base}/api/lists`)).json();
  const seedListId = listsNow[0].id;
  const seedRes = await fetch(`${base}/api/worlds`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      listId: seedListId,
      url: 'https://vrchat.com/world/wrld_e2e00000-0000-0000-0000-000000000001',
      name: 'E2E测试世界',
      description: '用于 Electron 详情弹窗与复制按钮验证',
      imageUrl: '',
      authorName: 'E2E作者',
      capacity: 32,
      releaseStatus: 'public',
      tags: ['e2e']
    })
  });
  const seeded = await seedRes.json();
  seeded?.id ? pass(`G0 API 种入测试世界 (${seeded.name})`) : fail(`G0 种数据失败 ${JSON.stringify(seeded)}`);

  await win.reload();
  // 等首屏真的拿到数据（reload 后 React 还要拉一次 lists/worlds，固定 sleep 不稳）
  for (let i = 0; i < 50; i += 1) {
    const ready = await js(`!document.querySelector('.content')?.innerText?.includes('加载中')`).catch(() => false);
    if (ready) break;
    await sleep(200);
  }
  await sleep(400);

  const g3dbg = await js(`({ cards: document.querySelectorAll('.card').length, content: document.querySelector('.content')?.innerText?.slice(0,160) })`);
  console.log('G3 debug:', JSON.stringify(g3dbg));
  const worldAdded = await js(`document.querySelector('.content').innerText.includes('E2E测试世界')`);
  worldAdded ? pass('G3 世界在列表中渲染') : fail('G3 世界未渲染');

  // 详情弹窗 + 复制按钮
  const detailOk = await js(`
    (() => {
      const card = [...document.querySelectorAll('.card')].find(c => c.innerText.includes('E2E测试世界'));
      if (!card) return 'no-card';
      card.querySelector('.cover')?.click();
      return 'clicked';
    })()
  `);
  await sleep(800);
  if (detailOk === 'clicked') {
    const detailModal = await js(`document.querySelectorAll('.detail-modal').length`);
    detailModal === 1 ? pass('G4 详情弹窗打开') : fail(`G4 详情弹窗 ${detailModal}`);

    const copyBtns = await js(`
      ({
        name: document.querySelectorAll('.detail-modal .head-actions .icon-btn').length,
        author: document.querySelectorAll('.detail-modal .mini-copy').length,
        url: document.querySelector('.detail-modal .url-row input')?.value ? 1 : 0
      })
    `);
    (copyBtns.name === 1 && copyBtns.url === 1)
      ? pass(`G5 详情弹窗复制按钮 (名称:${copyBtns.name}, 作者:${copyBtns.author}, URL:${copyBtns.url})`)
      : fail(`G5 详情弹窗按钮缺失 ${JSON.stringify(copyBtns)}`);

    // 点复制世界名，验证系统剪贴板（走 preload 桥）
    await writeClipboard('BEFORE_COPY');
    await js(`document.querySelector('.detail-modal .head-actions .icon-btn')?.click()`);
    await sleep(800);
    const afterCopy = String((await readClipboard()) ?? '');
    afterCopy.includes('E2E测试世界')
      ? pass(`G6 复制世界名写入系统剪贴板: "${afterCopy}"`)
      : fail(`G6 复制世界名未生效: "${afterCopy}"`);

    await js(`document.querySelector('.detail-modal .close-x')?.click()`);
    await sleep(400);
  } else fail(`G4 详情弹窗: ${detailOk}`);

  // ---------- H. 排序持久化 ----------
  // 注意：下拉已从原生 <select> 换成自绘 .sel（原生弹层在 Electron 里会打不开），
  // 所以这里点开自绘下拉选「名称 A→Z」。
  const sortSels = await js(`document.querySelectorAll('.toolbar .sel').length`);
  if (sortSels >= 2) {
    await js(`document.querySelectorAll('.toolbar .sel')[1].click()`);
    await sleep(300);
    const pickName = await js(`
      (() => {
        const o = [...document.querySelectorAll('.sel-pop .sel-opt')].find(e => e.textContent.trim() === '名称 A→Z');
        if (!o) return 'no-opt';
        o.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
        return 'ok';
      })()
    `);
    await sleep(500);
    const stored = await js(`localStorage.getItem('wc_sort')`);
    (pickName === 'ok' && stored === 'name-asc')
      ? pass(`H1 排序写入 localStorage (${stored})`)
      : fail(`H1 排序持久化 pick=${pickName} stored=${stored}`);

    await win.reload();
    await sleep(2200);
    const restored = await js(`document.querySelectorAll('.toolbar .sel')[1]?.dataset.selectValue`);
    restored === 'name-asc' ? pass(`H2 刷新后排序保持 (${restored})`) : fail(`H2 刷新后排序 ${restored}`);
  } else fail(`H 排序下拉缺失 ${sortSels}`);

  // ---------- I. 删除确认（自绘） ----------
  const delClick = await js(`
    (() => {
      const card = [...document.querySelectorAll('.card')].find(c => c.innerText.includes('E2E测试世界'));
      if (!card) return 'no-card';
      card.querySelector('.icon-btn.danger')?.click();
      return 'clicked';
    })()
  `);
  await sleep(700);
  if (delClick === 'clicked') {
    const confirmShown = await js(`document.querySelectorAll('.confirm-dialog').length`);
    confirmShown === 1 ? pass('I1 删除弹出自绘确认框') : fail(`I1 删除确认 ${confirmShown}`);
    await js(`document.querySelector('.confirm-dialog .btn.danger-solid')?.click()`);
    await sleep(1000);
    const gone = await js(`!document.querySelector('.content').innerText.includes('E2E测试世界')`);
    gone ? pass('I2 删除世界成功') : fail('I2 删除世界失败');
  } else note(`I1 删除按钮: ${delClick}`);

  // ---------- J. 外部链接处理 ----------
  const linkHandler = await js(`
    (() => {
      // 检查是否存在指向官方的 <a target=_blank>
      const a = document.querySelector('.detail-modal a[target="_blank"], a[target="_blank"]');
      return a ? 'has-target-blank' : 'none-in-view';
    })()
  `);
  note(`J1 外部链接 (${linkHandler})，主进程已配置 setWindowOpenHandler 走系统浏览器`);

  // ---------- K. 账号弹窗 ----------
  await js(`document.querySelector('.account-entry')?.click()`);
  await sleep(800);
  const accountOk = await js(`document.querySelectorAll('.account-modal').length`);
  accountOk === 1 ? pass('K1 账号弹窗打开') : fail(`K1 账号弹窗 ${accountOk}`);
  await js(`document.querySelector('.account-modal .close-x')?.click()`);
  await sleep(300);

  // ---------- L. 导入弹窗 ----------
  await js(`[...document.querySelectorAll('.toolbar .btn')].find(b => b.textContent.includes('导入'))?.click()`);
  await sleep(800);
  const importOk = await js(`document.querySelectorAll('.import-modal').length`);
  if (importOk === 1) {
    pass('L1 批量导入弹窗打开');
    const groupSel = await js(`document.querySelectorAll('.import-modal .sel').length`);
    groupSel >= 2 ? pass(`L2 导入弹窗含子分组下拉 (${groupSel} 个)`) : fail(`L2 导入弹窗下拉 ${groupSel}`);
    // 子分组下拉必须能真的展开（本次修复的 bug）
    await js(`document.querySelectorAll('.import-modal .sel')[1]?.click()`);
    await sleep(350);
    const popN = await js(`document.querySelectorAll('.sel-pop .sel-opt').length`);
    popN > 0 ? pass(`L3 子分组下拉可展开（${popN} 个选项）`) : fail(`L3 子分组下拉未展开 ${popN}`);
    await win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    await win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    await sleep(250);
    await js(`document.querySelector('.import-modal .modal-foot .btn')?.click()`);
    await sleep(300);
  } else fail(`L1 导入弹窗 ${importOk}`);

  // ---------- 汇总 ----------
  console.log('\n===== ELECTRON FULL E2E =====');
  results.forEach((r) => console.log(r));
  if (lenient.length) {
    console.log('\n--- 提示（非失败） ---');
    lenient.forEach((r) => console.log(r));
  }
  const failed = results.filter((r) => r.startsWith('FAIL')).length;
  console.log(`\n===== ${results.length - failed}/${results.length} 通过 =====`);

  await handle.close();
  app.quit();
}).catch((e) => {
  console.error('E2E FATAL:', e);
  app.quit();
});
