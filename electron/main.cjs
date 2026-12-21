// Electron 主进程：启动内嵌 Express 服务并加载窗口
// 数据目录: app.getPath('userData')/data  （开发模式回落到项目 data/）
const { app, BrowserWindow, shell, dialog, ipcMain } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { hasCloseWithSteamVrArg, createSteamVrWatcher } = require('./steamvr.cjs');
const { acquireSharedLock, formatBusyMessage } = require('./shared-lock.cjs');

const isDev = !app.isPackaged;

// 数据目录：打包后放 userData（可写），开发模式用项目内 data/
let dataDir;
if (isDev) {
  dataDir = path.join(__dirname, '..', 'data');
} else {
  dataDir = path.join(app.getPath('userData'), 'data');
}
fs.mkdirSync(dataDir, { recursive: true });
process.env.DATA_DIR = dataDir;

// 操作日志目录：默认写到「安装目录/logs」（不写 C 盘用户目录）
// 开发模式写项目根 logs/；打包后写 exe 同级 logs/，不可写时由 logger.js 回退到非系统盘
if (isDev) {
  process.env.APP_EXE_DIR = path.join(__dirname, '..');
} else {
  process.env.APP_EXE_DIR = path.dirname(app.getPath('exe'));
}
process.env.APP_VERSION = app.getVersion();

// 静态资源目录：打包后 resources/web-dist（extraResources 复制），开发模式用 web/dist
const webDist = isDev
  ? path.join(__dirname, '..', 'web', 'dist')
  : path.join(process.resourcesPath, 'web-dist');
process.env.WEB_DIST_DIR = webDist;

// 单实例锁：二次启动聚焦已有窗口
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

// 共享数据目录跨进程互斥：与 Tauri 版同一时间只允许一个版本运行
// （同一版本的重复启动仍由上面的 Electron 单实例锁负责聚焦已有窗口）
let sharedLock = null;
if (gotLock && !isDev) {
  const lock = acquireSharedLock(dataDir, 'electron');
  if (!lock.acquired) {
    dialog.showErrorBox('世界藏书馆', formatBusyMessage(lock.info));
    app.exit(0);
  } else {
    sharedLock = lock;
  }
}

let serverHandle = null;
let mainWindow = null;
let capture = null;
let captureSettings = { enabled: true, clipboard: true, browser: true, autoImport: false };
let steamvrWatcher = null;
let steamvrSettings = { closeWithSteamVR: true };
let launchedBySteamVr = hasCloseWithSteamVrArg(process.argv);

function syncSteamVrWatcher() {
  const shouldWatch = launchedBySteamVr && steamvrSettings.closeWithSteamVR !== false;
  if (shouldWatch) {
    if (!steamvrWatcher) {
      steamvrWatcher = createSteamVrWatcher({
        onExit: () => {
          console.log('[steamvr] 检测到 SteamVR 已退出，自动关闭世界藏书馆');
          app.quit();
        },
        log: (m) => { try { console.log('[steamvr]', m); } catch { /* ignore */ } }
      });
      steamvrWatcher.start();
    }
  } else if (steamvrWatcher) {
    steamvrWatcher.stop();
    steamvrWatcher = null;
  }
}

function createWindow(port) {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 600,
    backgroundColor: '#14131a',
    autoHideMenuBar: true,
    title: '世界藏书馆',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.cjs')
    }
  });

  mainWindow.loadURL(`http://127.0.0.1:${port}`);

  // 外部链接走系统浏览器
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
}

app.on('second-instance', (_event, argv) => {
  const fromSteamVr = hasCloseWithSteamVrArg(argv);
  if (fromSteamVr) {
    launchedBySteamVr = true;
    syncSteamVrWatcher();
  }
  if (mainWindow && !fromSteamVr) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

// ---------- IPC：剪贴板与外部链接（实现见 ipc.cjs，E2E 复用同一份） ----------
const { registerIpcHandlers } = require('./ipc.cjs');
if (gotLock) registerIpcHandlers();

if (gotLock) app.whenReady().then(async () => {
  try {
    // Windows 下绝对路径（d:\...）不能直接 import()，必须转 file:// URL
    const { pathToFileURL } = require('node:url');
    // server 位于项目根的 server/（开发）或 asar 内的 server/（打包：main 在 app.asar/electron/main.cjs）
    const serverPath = path.join(__dirname, '..', 'server', 'index.js');
    const serverUrl = pathToFileURL(serverPath).href;
    const mod = await import(serverUrl);
    serverHandle = mod.start({ port: 0 }); // 随机端口，避免冲突
    // 等 listen 完成拿到真实端口
    const waitPort = () => new Promise((resolve) => {
      const tick = () => {
        try {
          const p = serverHandle.port;
          if (p > 0) return resolve(p);
        } catch { /* not ready */ }
        setTimeout(tick, 30);
      };
      tick();
    });
    const port = await waitPort();
    createWindow(port);

    // ---------- 捕获器：剪贴板 / 浏览器地址栏 ----------
    // 只负责发现候选并通知渲染进程，导入由用户在前端弹窗里确认。
    const { CaptureManager } = require('./capture.cjs');
    capture = new CaptureManager({
      getWindow: () => mainWindow,
      getSettings: () => captureSettings,
      log: (m) => { try { console.log('[capture]', m); } catch { /* ignore */ } }
    });

    // 渲染进程把当前设置（来自 /api/settings）同步过来
    ipcMain.handle('app:capture-settings', (_e, settings) => {
      if (settings && typeof settings === 'object') {
        captureSettings = {
          enabled: settings.enabled !== false,
          clipboard: settings.clipboard !== false,
          browser: settings.browser !== false,
          autoImport: settings.autoImport === true
        };
        capture.applySettings(captureSettings);
      }
      return { ok: true, settings: captureSettings };
    });

    ipcMain.handle('app:steamvr-settings', (_e, settings) => {
      if (settings && typeof settings === 'object') {
        steamvrSettings = {
          closeWithSteamVR: settings.closeWithSteamVR !== false
        };
        syncSteamVrWatcher();
      }
      return { ok: true, settings: steamvrSettings };
    });

    // 启动时先把库里的设置读出来，避免「用户关了捕获但启动瞬间仍在监听」
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/settings`);
      const body = await res.json();
      const cap = body?.capture;
      if (cap && typeof cap === 'object') {
        captureSettings = {
          enabled: cap.enabled !== false,
          clipboard: cap.clipboard !== false,
          browser: cap.browser !== false,
          autoImport: cap.autoImport === true
        };
      }
      const svr = body?.steamvr;
      if (svr && typeof svr === 'object') {
        steamvrSettings = {
          closeWithSteamVR: svr.closeWithSteamVR !== false
        };
      }
    } catch { /* 读不到就按默认值（开启） */ }

    capture.start();
    capture.applySettings(captureSettings);
    syncSteamVrWatcher();
  } catch (err) {
    console.error('启动失败:', err);
    dialog.showErrorBox('世界藏书馆启动失败', String(err?.stack || err));
    app.quit();
  }
});

app.on('before-quit', () => {
  if (sharedLock) sharedLock.release();
  if (steamvrWatcher) steamvrWatcher.stop();
  if (capture) capture.stop();
});

app.on('will-quit', () => {
  if (sharedLock) sharedLock.release();
});

app.on('window-all-closed', async () => {
  if (sharedLock) sharedLock.release();
  if (steamvrWatcher) steamvrWatcher.stop();
  if (capture) capture.stop();
  if (serverHandle?.close) await serverHandle.close();
  app.quit();
});
