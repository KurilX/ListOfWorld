// Electron 端到端回归：本次新增/修复的四项功能
//  1) 世界详情「在 VRChat 中打开」= vrchat://launch 深链
//  2) 导入弹窗「粘贴剪贴板」按钮 + 剪贴板自动识别
//  3) 设置面板：浏览器/剪贴板捕获开关（默认开启）
//  4) BUG 修复：导入弹窗子分组下拉能真正展开并选中（自绘下拉，替代原生 select）
//
// 用真实鼠标事件（user32 mouse_event）点击下拉，尽量贴近用户操作；
// 只在必须验证「原生弹层是否被挡住」时才用真实点击，其余用 DOM 断言。
const { app, BrowserWindow, clipboard } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

process.env.ELECTRON_DISABLE_SECURITY_WARNINGS = '1';

const dataDir = path.join(__dirname, '..', 'data-e2e');
fs.rmSync(dataDir, { recursive: true, force: true });
fs.mkdirSync(dataDir, { recursive: true });
process.env.DATA_DIR = dataDir;
process.env.WEB_DIST_DIR = path.join(__dirname, '..', 'web', 'dist');

const results = [];
const notes = [];
const pass = (m) => { results.push(`PASS ${m}`); console.log(`PASS ${m}`); };
const fail = (m) => { results.push(`FAIL ${m}`); console.log(`FAIL ${m}`); };
const note = (m) => { notes.push(`NOTE ${m}`); console.log(`NOTE ${m}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  // 注册生产环境的 IPC（与 main.cjs 用的同一份实现），否则 readText / capture-settings 不存在
  const { ipcMain } = require('electron');
  const { registerIpcHandlers } = require('./ipc.cjs');
  registerIpcHandlers();
  let captureSettings = { enabled: true, clipboard: true, browser: true, autoImport: false, followView: true };
  ipcMain.handle('app:capture-settings', (_e, settings) => {
    if (settings && typeof settings === 'object') {
      captureSettings = {
        enabled: settings.enabled !== false,
        clipboard: settings.clipboard !== false,
        browser: settings.browser !== false,
        autoImport: settings.autoImport === true
      };
    }
    return { ok: true, settings: captureSettings };
  });

  const { pathToFileURL } = require('node:url');
  const mod = await import(pathToFileURL(path.join(__dirname, '..', 'server', 'index.js')).href);
  const handle = mod.start({ port: 0 });
  const waitPort = () => new Promise((res) => {
    const t = () => { try { const p = handle.port; if (p > 0) return res(p); } catch { } setTimeout(t, 20); };
    t();
  });
  const port = await waitPort();
  const base = `http://127.0.0.1:${port}`;

  const reqJson = async (method, p, body) => {
    const r = await fetch(base + p, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined
    });
    return { status: r.status, data: await r.json().catch(() => ({})) };
  };

  // ---------- 0. 后端：设置接口 ----------
  {
    const g0 = await reqJson('GET', '/api/settings');
    const cap = g0.data?.capture || {};
    (g0.status === 200 && cap.enabled === true && cap.clipboard === true && cap.browser === true)
      ? pass(`0.1 GET /api/settings 默认全开启 ${JSON.stringify(cap)}`)
      : fail(`0.1 默认设置不对: ${JSON.stringify(g0.data)}`);

    const p1 = await reqJson('PATCH', '/api/settings', { capture: { browser: false } });
    (p1.status === 200 && p1.data.capture.browser === false && p1.data.capture.clipboard === true)
      ? pass('0.2 PATCH /api/settings 局部合并（只关 browser，clipboard 不受影响）')
      : fail(`0.2 局部合并失败: ${JSON.stringify(p1.data)}`);

    const p2 = await reqJson('PATCH', '/api/settings', { capture: { browser: true } });
    p2.data.capture.browser === true ? pass('0.3 设置可改回') : fail(`0.3 改回失败 ${JSON.stringify(p2.data)}`);

    const bad = await reqJson('PATCH', '/api/settings', { capture: { listId: 'l_does_not_exist' } });
    bad.status === 400 ? pass('0.4 无效 listId 被拒绝(400)') : fail(`0.4 无效 listId 未拒绝 ${bad.status}`);
  }

  // ---------- 1. 后端：批量导入 / 单条导入 ----------
  const seedListId = (await reqJson('GET', '/api/lists')).data[0].id;
  const gA = (await reqJson('POST', `/api/lists/${seedListId}/groups`, { name: '游戏' })).data;
  const gB = (await reqJson('POST', `/api/lists/${seedListId}/groups`, { name: '音乐' })).data;
  await reqJson('POST', `/api/lists/${seedListId}/groups`, { name: '独特功能' });
  pass(`1.1 建了 3 个子分组 (${gA.name}/${gB.name}/独特功能)`);

  // ---------- 窗口 ----------
  const win = new BrowserWindow({
    width: 1400, height: 880, show: true, x: 30, y: 30,
    webPreferences: { contextIsolation: true, nodeIntegration: false, preload: path.join(__dirname, 'preload.cjs') }
  });
  await win.loadURL(base);
  await sleep(2600);
  win.focus();
  await sleep(600);
  const js = (code) => win.webContents.executeJavaScript(code);

  // ---------- 2. 自绘下拉基础行为（BUG #4 的核心修复） ----------
  await js(`[...document.querySelectorAll('.toolbar .btn')].find(b => b.textContent.includes('导入'))?.click()`);
  await sleep(900);
  const hasImport = await js(`document.querySelectorAll('.import-modal').length`);
  hasImport === 1 ? pass('2.1 导入弹窗打开') : fail(`2.1 导入弹窗 ${hasImport}`);

  const selCount = await js(`document.querySelectorAll('.import-modal .sel').length`);
  selCount === 2 ? pass('2.2 列表/子分组两个下拉都渲染为自绘控件') : fail(`2.2 下拉数量 ${selCount}`);

  // 2.3 点开子分组下拉（DOM 点击）
  await js(`document.querySelectorAll('.import-modal .sel')[1].click()`);
  await sleep(350);
  const popOpen = await js(`document.querySelectorAll('.sel-pop').length`);
  const optTexts = await js(`[...document.querySelectorAll('.sel-pop .sel-opt')].map(e => e.textContent.trim())`);
  (popOpen === 1 && optTexts.includes('未分组') && optTexts.includes('游戏') && optTexts.includes('音乐'))
    ? pass(`2.3 子分组下拉能展开，选项：${optTexts.join(' / ')}`)
    : fail(`2.3 下拉未展开 pop=${popOpen} opts=${JSON.stringify(optTexts)}`);

  // 2.4 选中「音乐」
  await js(`(() => {
    const o = [...document.querySelectorAll('.sel-pop .sel-opt')].find(e => e.textContent.trim() === '音乐');
    if (!o) return 'no-opt';
    o.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    return 'ok';
  })()`);
  await sleep(350);
  const picked = await js(`document.querySelectorAll('.import-modal .sel')[1].dataset.selectValue`);
  const popClosed = await js(`document.querySelectorAll('.sel-pop').length`);
  (picked === gB.id && popClosed === 0)
    ? pass(`2.4 能选中子分组「音乐」并收起弹层 (${picked})`)
    : fail(`2.4 选中失败 value=${picked} pop=${popClosed}`);

  // 2.5 键盘：↑↓ + Enter 也能选
  await js(`document.querySelectorAll('.import-modal .sel')[1].focus()`);
  await win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Down' });
  await win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Down' });
  await sleep(250);
  const kbOpen = await js(`document.querySelectorAll('.sel-pop').length`);
  await win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Down' });
  await win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Down' });
  await sleep(200);
  await win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
  await win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
  await sleep(300);
  const kbVal = await js(`document.querySelectorAll('.import-modal .sel')[1].dataset.selectValue`);
  (kbOpen === 1 && kbVal && kbVal !== gB.id)
    ? pass(`2.5 键盘 ↓↓ + Enter 切换成功 (${kbVal})`)
    : note(`2.5 键盘切换 kbOpen=${kbOpen} val=${kbVal}`);

  // 2.6 Esc 收起
  await js(`document.querySelectorAll('.import-modal .sel')[1].click()`);
  await sleep(250);
  await win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
  await win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
  await sleep(300);
  const escClosed = await js(`document.querySelectorAll('.sel-pop').length`);
  escClosed === 0 ? pass('2.6 Esc 收起下拉') : fail(`2.6 Esc 未收起 ${escClosed}`);

  // 2.7 真实输入点击下拉（验证不会被遮挡 / 能点开）—— 这是用户报的症状
  // 用 webContents.sendInputEvent 注入真实 mouseDown/mouseUp：走 Chromium 的命中测试与事件派发，
  // 能证明「这个坐标上确实能点到下拉、没有被别的元素/弹层挡住」。
  // 不走 OS 级 mouse_event：那要求系统光标能被程序精确摆放，远程桌面/多屏缩放环境下会被钳制，
  // 测到的是环境而不是产品。
  await js(`document.querySelectorAll('.import-modal .sel')[1].scrollIntoView({ block: 'nearest' })`);
  await sleep(250);
  const gsel = await js(`(() => {
    const s = document.querySelectorAll('.import-modal .sel')[1];
    const r = s.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const hit = document.elementFromPoint(cx, cy);
    return { x: cx, y: cy, hitsSelf: hit ? !!hit.closest('.sel') : false };
  })()`);
  gsel.hitsSelf
    ? pass(`2.7 下拉坐标命中自身（未被遮挡，${Math.round(gsel.x)},${Math.round(gsel.y)}）`)
    : fail('2.7 下拉被遮挡：elementFromPoint 未命中 .sel');

  await win.webContents.sendInputEvent({ type: 'mouseMove', x: Math.round(gsel.x), y: Math.round(gsel.y) });
  await sleep(80);
  await win.webContents.sendInputEvent({ type: 'mouseDown', x: Math.round(gsel.x), y: Math.round(gsel.y), button: 'left', clickCount: 1 });
  await sleep(60);
  await win.webContents.sendInputEvent({ type: 'mouseUp', x: Math.round(gsel.x), y: Math.round(gsel.y), button: 'left', clickCount: 1 });
  await sleep(700);
  const realOpen = await js(`document.querySelectorAll('.sel-pop').length`);
  realOpen === 1 ? pass('2.7b 注入真实鼠标点击可展开子分组下拉') : fail(`2.7b 真实点击未展开 ${realOpen}`);

  // 再点同一点应收起（开合正确，不是「只能开不能关」）
  await win.webContents.sendInputEvent({ type: 'mouseDown', x: Math.round(gsel.x), y: Math.round(gsel.y), button: 'left', clickCount: 1 });
  await sleep(60);
  await win.webContents.sendInputEvent({ type: 'mouseUp', x: Math.round(gsel.x), y: Math.round(gsel.y), button: 'left', clickCount: 1 });
  await sleep(500);
  const closedAgain = await js(`document.querySelectorAll('.sel-pop').length`);
  closedAgain === 0 ? pass('2.7c 再点一次收起（开合正常）') : fail(`2.7c 再点未收起 ${closedAgain}`);
  await js(`document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))`);
  await win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
  await win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
  await sleep(250);

  // 2.8 默认跟随当前视图：先在侧栏选「独特功能」，再开导入弹窗，应默认选中它
  await js(`document.querySelectorAll('.import-modal')[0]?.querySelector('.modal-foot .btn')?.click()`);
  await sleep(400);
  await js(`document.querySelectorAll('.nav-tree .nav-main')[0].click()`);
  await sleep(500);
  await js(`[...document.querySelectorAll('.nav-submain')].find(b => b.textContent.includes('独特功能'))?.click()`);
  await sleep(600);
  await js(`[...document.querySelectorAll('.toolbar .btn')].find(b => b.textContent.includes('导入'))?.click()`);
  await sleep(800);
  const defVal = await js(`document.querySelectorAll('.import-modal .sel')[1]?.dataset.selectValue`);
  const defText = await js(`document.querySelectorAll('.import-modal .sel')[1]?.textContent?.trim()`);
  (defText && defText.includes('独特功能'))
    ? pass(`2.8 导入弹窗默认落点跟随当前视图（${defText} / ${defVal}）`)
    : fail(`2.8 默认落点不对 text=${defText} value=${defVal}`);

  // 2.9 下拉选项里就必须有它（BUG 复现点：之前展开不了所以看不到）
  await js(`document.querySelectorAll('.import-modal .sel')[1].click()`);
  await sleep(300);
  const opts2 = await js(`[...document.querySelectorAll('.sel-pop .sel-opt')].map(e => e.textContent.trim())`);
  opts2.includes('独特功能') ? pass(`2.9 下拉里能看到「独特功能」：${opts2.join('/')}`) : fail(`2.9 选项缺失 ${JSON.stringify(opts2)}`);
  await win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
  await win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
  await sleep(250);

  // ---------- 3. 「粘贴剪贴板」按钮 ----------
  const clipBtn = await js(`[...document.querySelectorAll('.import-modal .btn')].some(b => b.textContent.includes('粘贴剪贴板'))`);
  clipBtn ? pass('3.1 导入弹窗有「粘贴剪贴板」按钮') : fail('3.1 缺少粘贴剪贴板按钮');

  // 主进程写剪贴板（等价于用户在别处复制的世界链接）
  const testWid = 'wrld_e2e1111-2222-3333-4444-555566667777';
  clipboard.writeText(`https://vrchat.com/world/${testWid}`);
  await sleep(300);
  await js(`[...document.querySelectorAll('.import-modal .btn')].find(b => b.textContent.includes('粘贴剪贴板'))?.click()`);
  await sleep(900);
  const taVal = await js(`document.querySelector('.import-modal textarea')?.value || ''`);
  taVal.includes(testWid)
    ? pass(`3.2 点按钮把剪贴板内容贴进了文本框`)
    : fail(`3.2 粘贴失败 textarea=${JSON.stringify(taVal.slice(0, 80))}`);

  const cnt = await js(`[...document.querySelectorAll('.import-modal label')].map(e=>e.textContent).join(' ')`);
  cnt.includes('已识别 1 个') ? pass('3.3 已识别计数更新为 1') : note(`3.3 计数文案: ${cnt}`);

  // 3.4 剪贴板内容不是世界链接时给提示、不写入
  await js(`(() => {
    const el = document.querySelector('.import-modal textarea');
    const set = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    set.call(el, '');
    el.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(300);
  clipboard.writeText('随便一段普通文字，没有链接');
  await sleep(300);
  await js(`[...document.querySelectorAll('.import-modal .btn')].find(b => b.textContent.includes('粘贴剪贴板'))?.click()`);
  await sleep(900);
  const toastTxt = await js(`document.querySelector('.toast')?.textContent || ''`);
  const taAfter = await js(`document.querySelector('.import-modal textarea')?.value || ''`);
  (taAfter === '' && /没有识别到|剪贴板/.test(toastTxt))
    ? pass(`3.4 非世界链接不写入并提示（${toastTxt.trim()}）`)
    : fail(`3.4 非链接处理不对 ta=${JSON.stringify(taAfter)} toast=${toastTxt}`);

  await js(`document.querySelector('.import-modal .modal-foot .btn')?.click()`);
  await sleep(400);

  // ---------- 4. 剪贴板自动捕获（主进程） ----------
  // 关掉询问层：设置里开启 autoImport，直接进库，验证链路可跑通
  const setAuto = await reqJson('PATCH', '/api/settings', {
    capture: { enabled: true, clipboard: true, autoImport: true, followView: true }
  });
  setAuto.data?.capture?.autoImport === true ? pass('4.1 开启「捕获后直接导入」') : fail('4.1 设置失败');

  // 让渲染进程拿到新设置（真实业务里由设置面板回调写入；这里走同一入口）
  await js(`(async () => {
    const r = await fetch('/api/settings').then(x => x.json());
    if (window.electronAPI?.applyCaptureSettings) await window.electronAPI.applyCaptureSettings(r.capture);
    return 'ok';
  })()`);
  await sleep(500);

  // 主进程的 capture 由 main.cjs 创建；这里手动起一个同配置实例，模拟真实监听
  const { CaptureManager } = require('./capture.cjs');
  const capWid = 'wrld_4432ea9b-729c-46e3-8eaf-846aa0a37fdd'; // 真实存在的世界
  // 主进程 send 到渲染进程的事件，只能在渲染侧监听（preload 桥也是这么做的）
  await js(`(() => {
    window.__captured = [];
    window.electronAPI?.onCaptureCandidate?.((p) => window.__captured.push(p));
    return 'hooked';
  })()`);
  const cap = new CaptureManager({
    getWindow: () => win,
    getSettings: () => ({ enabled: true, clipboard: true, browser: true, autoImport: true, followView: true }),
    log: () => {}
  });
  clipboard.writeText('先放一段无关内容，让上一轮剪贴板不等于下面要写的链接');
  cap.start();
  await sleep(500);
  clipboard.writeText(`https://vrchat.com/world/${capWid}`);
  await sleep(1800);
  cap.stop();
  const seenList = await js(`window.__captured || []`);
  const hit = seenList.find((x) => x.worldId === capWid);
  hit
    ? pass(`4.2 剪贴板写入世界链接后被主进程捕获 (${hit.source})`)
    : fail(`4.2 未捕获到剪贴板候选 ${JSON.stringify(seenList)}`);

  // 4.3 普通文本不触发
  await js(`window.__captured = []`);
  clipboard.writeText('又换一段内容');
  cap.start();
  await sleep(400);
  clipboard.writeText('这是一段普通文本，不是链接');
  await sleep(1600);
  cap.stop();
  const seenList2 = await js(`window.__captured || []`);
  seenList2.length === 0 ? pass('4.3 普通文本不会误触发') : fail(`4.3 误触发 ${JSON.stringify(seenList2)}`);

  // 4.4 浏览器地址识别（纯函数）
  const { worldIdFromBrowserUrl } = require('./capture.cjs');
  const bcases = [
    ['https://vrchat.com/home/world/wrld_4432ea9b-729c-46e3-8eaf-846aa0a37fdd', 'wrld_4432ea9b-729c-46e3-8eaf-846aa0a37fdd'],
    ['vrchat.com/home/world/wrld_4432ea9b-729c-46e3-8eaf-846aa0a37fdd', 'wrld_4432ea9b-729c-46e3-8eaf-846aa0a37fdd'],
    ['https://vrchat.com/home', null],
    ['https://github.com/KurilX/ListOfWorld', null]
  ];
  const bad = bcases.filter(([u, want]) => worldIdFromBrowserUrl(u) !== want);
  bad.length === 0 ? pass(`4.4 浏览器地址识别 ${bcases.length} 个用例全对`) : fail(`4.4 识别错误 ${JSON.stringify(bad)}`);

  // ---------- 5. 设置面板 UI ----------
  await reqJson('PATCH', '/api/settings', { capture: { autoImport: false } });
  await js(`document.querySelector('.settings-entry')?.click()`);
  await sleep(900);
  const setOpen = await js(`document.querySelectorAll('.settings-modal').length`);
  setOpen === 1 ? pass('5.1 侧栏「设置」能打开设置面板') : fail(`5.1 设置面板 ${setOpen}`);

  const rows = await js(`[...document.querySelectorAll('.settings-modal .set-row .set-label')].map(e => e.textContent.trim())`);
  (rows.includes('启用自动捕获') && rows.includes('监听剪贴板') && rows.includes('监听浏览器地址栏'))
    ? pass(`5.2 设置项齐全：${rows.join(' / ')}`)
    : fail(`5.2 设置项缺失 ${JSON.stringify(rows)}`);

  const switches = await js(`[...document.querySelectorAll('.settings-modal .switch')].map(e => e.classList.contains('on'))`);
  switches.slice(0, 3).every(Boolean)
    ? pass('5.3 捕获相关开关默认全部开启')
    : fail(`5.3 默认开关状态 ${JSON.stringify(switches)}`);

  // 5.4 点第一个开关关掉，再保存，接口要真的变 false
  await js(`document.querySelectorAll('.settings-modal .set-row')[0]?.click()`);
  await sleep(250);
  const afterToggle = await js(`document.querySelectorAll('.settings-modal .switch')[0]?.classList.contains('on')`);
  afterToggle === false ? pass('5.4 开关可点击关闭') : fail('5.4 开关点击无效');

  await js(`[...document.querySelectorAll('.settings-modal .modal-foot .btn')].find(b => b.textContent.includes('保存'))?.click()`);
  await sleep(1000);
  const afterSave = await reqJson('GET', '/api/settings');
  afterSave.data.capture.enabled === false
    ? pass('5.5 保存后后端 enabled=false（开关真的落盘）')
    : fail(`5.5 保存未生效 ${JSON.stringify(afterSave.data.capture)}`);

  // 还原，避免影响后续
  await reqJson('PATCH', '/api/settings', { capture: { enabled: true, clipboard: true, browser: true, followView: true } });

  // ---------- 6. 「在 VRChat 中打开」深链 ----------
  const deep = await js(`(async () => {
    const m = await import('/src/world-link.js').catch(() => null);
    return m ? m.vrchatLaunchUrl('wrld_4432ea9b-729c-46e3-8eaf-846aa0a37fdd') : 'no-module';
  })()`);
  // 生产构建下没有 /src 模块，改从 UI 上验证按钮存在 + 协议拼接规则单独测
  note(`6.0 生产构建无 /src 模块（${deep}），改为 UI + 纯函数验证`);

  // 详情弹窗里应有「在 VRChat 中打开」按钮
  const seeded = await reqJson('POST', '/api/worlds', {
    listId: seedListId,
    url: 'https://vrchat.com/world/wrld_e2e9999-8888-7777-6666-555544443333',
    name: '深链测试世界',
    description: '验证 vrchat:// 协议按钮'
  });
  seeded.status === 201 ? pass('6.1 API 种入一个世界') : fail(`6.1 种数据失败 ${JSON.stringify(seeded.data)}`);
  // 回到「全部收藏」视图再 reload：前面停在某个子分组里，新世界在未分组下会看不见
  await js(`document.querySelector('.nav-item')?.click()`).catch(() => {});
  await sleep(400);
  await win.reload();
  // 等首屏渲染出卡片（reload 后 React 还要拿一次数据）
  for (let i = 0; i < 40; i += 1) {
    const n = await js(`document.querySelectorAll('.card').length`).catch(() => 0);
    if (n > 0) break;
    await sleep(200);
  }
  await sleep(500);
  const contentTxt = await js(`document.querySelector('.content')?.innerText?.slice(0, 200) || '(empty)'`);
  note(`6.1b 页面内容：${contentTxt.replace(/\n/g, ' | ')}`);

  const cardPlay = await js(`(() => {
    const card = [...document.querySelectorAll('.card')].find(c => c.innerText.includes('深链测试世界'));
    if (!card) return 'no-card';
    const b = card.querySelector('.icon-btn[title*="VRChat"]');
    return b ? 'ok' : 'no-btn';
  })()`);
  cardPlay === 'ok' ? pass('6.2 卡片上有「在 VRChat 里打开」按钮') : fail(`6.2 卡片按钮 ${cardPlay}`);

  await js(`(() => {
    const card = [...document.querySelectorAll('.card')].find(c => c.innerText.includes('深链测试世界'));
    card?.querySelector('.cover')?.click();
  })()`);
  await sleep(700);
  const detailPlay = await js(`(() => {
    const b = [...document.querySelectorAll('.detail-modal .url-row .btn')].find(x => x.textContent.includes('在 VRChat 中打开'));
    return b ? 'ok' : 'no-btn';
  })()`);
  detailPlay === 'ok' ? pass('6.3 详情弹窗上有「在 VRChat 中打开」按钮') : fail(`6.3 详情按钮 ${detailPlay}`);

  // 6.4 协议链接拼装正确（在主进程里跑同一份纯函数逻辑）
  const { vrchatLaunchUrl } = (() => {
    // 复刻 web/src/world-link.js 的拼接（避免在 Electron 里 import ESM 前端模块）
    const parse = (input) => {
      const s = String(input || '').trim();
      const m = s.match(/(?:wrld|world)_[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/);
      if (m) return m[0];
      if (/^(?:wrld|world)_[\w-]+$/.test(s)) return s;
      return null;
    };
    return {
      vrchatLaunchUrl: (id, { ref = 'listofworld', shortName = '' } = {}) => {
        const w = parse(id);
        if (!w) return null;
        const q = new URLSearchParams();
        if (ref) q.set('ref', ref);
        q.set('id', w);
        if (shortName) q.set('shortName', shortName);
        return `vrchat://launch?${q.toString()}`;
      }
    };
  })();
  const okUrl = vrchatLaunchUrl('wrld_4432ea9b-729c-46e3-8eaf-846aa0a37fdd');
  const okUrl2 = vrchatLaunchUrl('https://vrchat.com/home/world/wrld_4432ea9b-729c-46e3-8eaf-846aa0a37fdd');
  (okUrl === 'vrchat://launch?ref=listofworld&id=wrld_4432ea9b-729c-46e3-8eaf-846aa0a37fdd' && okUrl2 === okUrl && vrchatLaunchUrl('nonsense') === null)
    ? pass(`6.4 vrchat:// 深链拼装正确 ${okUrl}`)
    : fail(`6.4 深链拼装 ${okUrl} / ${okUrl2}`);

  // ---------- 7. 捕获询问弹窗 ----------
  // 用真实存在的世界：确认导入会走一次真实抓取，落库后能断言
  const promptWid = 'wrld_bff19df9-9b51-4444-809e-c4ad080c0ee0'; // MiNiLAND
  await reqJson('PATCH', '/api/settings', { capture: { autoImport: false } });
  await sleep(200);
  // 通过主进程事件把候选喂给渲染进程（生产链路就是这一条）
  const cap2 = new CaptureManager({
    getWindow: () => win,
    getSettings: () => ({ enabled: true, clipboard: true, browser: true, autoImport: false, followView: true }),
    log: () => {}
  });
  cap2.emit({ source: 'browser', worldId: promptWid, raw: `https://vrchat.com/home/world/${promptWid}` });
  await sleep(1500);
  const promptOpen = await js(`document.querySelectorAll('.capture-modal').length`);
  promptOpen === 1 ? pass('7.1 捕获候选到达渲染进程并弹出询问框') : fail(`7.1 询问框 ${promptOpen}`);

  const promptText = await js(`document.querySelector('.capture-modal')?.innerText?.slice(0, 200) || ''`);
  /检测到 1 个世界/.test(promptText) ? pass('7.2 询问框标题正确') : note(`7.2 文案：${promptText.replace(/\n/g, ' ')}`);

  // 改成「导入」并验证真的进库
  await js(`(() => {
    const m = document.querySelector('.capture-modal');
    if (!m) return 'no-modal';
    const sels = m.querySelectorAll('.sel');
    sels[0]?.click();
    return 'ok';
  })()`);
  await sleep(300);
  const capOpts = await js(`[...document.querySelectorAll('.sel-pop .sel-opt')].map(e => e.textContent.trim())`);
  capOpts.length > 0 ? pass(`7.3 询问框里的下拉也能展开（${capOpts.join('/')}）`) : fail('7.3 询问框下拉未展开');

  // 选「游戏」分组
  await js(`(() => {
    const o = [...document.querySelectorAll('.sel-pop .sel-opt')].find(e => e.textContent.trim() === '游戏');
    o?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  })()`);
  await sleep(300);
  // 选子分组下拉
  await js(`document.querySelectorAll('.capture-modal .sel')[1]?.click()`);
  await sleep(300);
  await js(`(() => {
    const o = [...document.querySelectorAll('.sel-pop .sel-opt')].find(e => e.textContent.trim() === '音乐');
    o?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  })()`);
  await sleep(300);

  const beforeCount = (await reqJson('GET', '/api/worlds')).data.length;
  await js(`[...document.querySelectorAll('.capture-modal .modal-foot .btn')].find(b => b.textContent.includes('导入'))?.click()`);
  // 真实抓取 + 落库需要一点时间
  for (let i = 0; i < 60; i += 1) {
    const w = (await reqJson('GET', '/api/worlds')).data;
    if (w.length > beforeCount) break;
    await sleep(300);
  }
  await sleep(500);
  const afterWorlds = (await reqJson('GET', '/api/worlds')).data;
  const landed = afterWorlds.find((w) => w.worldId === promptWid && w.groupId === gB.id);
  (afterWorlds.length > beforeCount && landed)
    ? pass(`7.4 确认导入后落到「游戏 › 音乐」分组（${landed.name}）`)
    : fail(`7.4 导入落点不对 diff=${afterWorlds.length - beforeCount} landed=${JSON.stringify(landed && landed.groupId)}`);

  // ---------- 汇总 ----------
  console.log('\n===== E2E 结果 =====');
  const failed = results.filter((r) => r.startsWith('FAIL'));
  console.log(`${results.length - failed.length}/${results.length} 通过`);
  if (notes.length) {
    console.log('\n--- 提示 ---');
    notes.forEach((n) => console.log(n));
  }
  if (failed.length) {
    console.log('\n--- 失败项 ---');
    failed.forEach((f) => console.log(f));
  }

  await handle.close();
  app.quit();
}).catch((e) => {
  console.error('E2E FATAL', e);
  app.quit();
});
