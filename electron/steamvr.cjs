// SteamVR 联动模块（Windows）：
//   1. 解析/写入 SteamVR 的 OpenVR manifest（.vrmanifest）与 autolaunch 配置
//   2. 轮询检测 vrserver.exe 进程状态：当由 SteamVR 拉起（--close-with-steamvr）后
//      检测到 SteamVR 退出时，触发优雅退出，避免后台窗口残留。
//
// 只依赖 Node 内置模块（fs / path / child_process），无原生 C++ 依赖，方便单测与跨环境打包。

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

const APP_KEY = 'com.kurilx.listofworld';
const LEGACY_APP_KEYS = ['com.custom.listofworld'];
const CLOSE_ARG = '--close-with-steamvr';
const MANIFEST_FILENAME = 'ListOfWorld.vrmanifest';
const DEFAULT_POLL_MS = 3000;
const DEFAULT_MISS_THRESHOLD = 2;

function hasCloseWithSteamVrArg(argv = process.argv) {
  if (!Array.isArray(argv)) return false;
  return argv.some((arg) => String(arg).trim().toLowerCase() === CLOSE_ARG);
}

/**
 * 解析 tasklist /FI "IMAGENAME eq vrserver.exe" /NH /FO CSV 的输出。
 * 无匹配进程时 Windows 会输出本地化提示文本（如 "信息: 没有运行的任务..."），不含引号包裹的 vrserver.exe。
 */
function parseVrServerTasklistOutput(stdout) {
  if (!stdout) return false;
  return /^\s*"?vrserver\.exe"?\s*(?:,|\s|$)/im.test(String(stdout));
}

/**
 * 检测 SteamVR 核心进程（vrserver.exe）当前是否正在运行。
 * 非 Windows 平台默认返回 false（当前仅 Windows 需要联动）。
 */
function isSteamVrRunning({ exec = execFile, platform = process.platform, timeoutMs = 2500 } = {}) {
  if (platform !== 'win32') return Promise.resolve(false);
  return new Promise((resolve) => {
    exec(
      'tasklist',
      ['/FI', 'IMAGENAME eq vrserver.exe', '/NH', '/FO', 'CSV'],
      { windowsHide: true, timeout: timeoutMs },
      (err, stdout) => {
        if (err) return resolve(false);
        resolve(parseVrServerTasklistOutput(stdout));
      }
    );
  });
}

/**
 * 创建 SteamVR 退出监听器。
 * 状态机：idle -> sawRunning=true -> 连续 missThreshold 次未检测到 vrserver.exe -> 触发 onExit。
 * 这样即使用户无意间单独带参运行、或 SteamVR 启动稍慢，都不会提前误退出。
 */
function createSteamVrWatcher({
  isRunning = isSteamVrRunning,
  onExit = () => {},
  pollMs = DEFAULT_POLL_MS,
  missThreshold = DEFAULT_MISS_THRESHOLD,
  log = () => {}
} = {}) {
  let timer = null;
  let stopped = false;
  let inFlight = false;
  let sawRunning = false;
  let missCount = 0;

  async function tick() {
    if (stopped || inFlight) return;
    inFlight = true;
    try {
      const running = await isRunning();
      if (stopped) return;
      if (running) {
        if (!sawRunning) log('检测到 vrserver.exe 运行中，开始监听 SteamVR 退出');
        sawRunning = true;
        missCount = 0;
      } else if (sawRunning) {
        missCount += 1;
        log(`未检测到 vrserver.exe (${missCount}/${missThreshold})`);
        if (missCount >= missThreshold) {
          stop();
          log('SteamVR 已退出，准备自动关闭程序');
          await onExit();
        }
      }
    } catch (err) {
      log(`检测 SteamVR 状态异常: ${err?.message || err}`);
    } finally {
      inFlight = false;
    }
  }

  function start() {
    if (timer || stopped) return;
    // 延迟一小会儿做首轮探测，避开主窗口刚启动的 I/O 峰值
    timer = setInterval(tick, pollMs);
    setTimeout(() => { if (!stopped) tick(); }, Math.min(1000, pollMs));
  }

  function stop() {
    if (stopped) return;
    stopped = true;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  function getState() {
    return {
      running: timer !== null && !stopped,
      sawRunning,
      missCount,
      stopped
    };
  }

  return { start, stop, tick, getState };
}

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 3) + '\n', 'utf8');
  fs.renameSync(tmp, filePath);
}

/**
 * 读取本机 SteamVR 配置目录（来自 %LOCALAPPDATA%\openvr\openvrpaths.vrpath）。
 */
function resolveSteamVrConfigDir({ localAppData = process.env.LOCALAPPDATA, vrpathFile } = {}) {
  const vrpath = vrpathFile || (localAppData ? path.join(localAppData, 'openvr', 'openvrpaths.vrpath') : null);
  if (!vrpath) return null;
  const parsed = readJsonSafe(vrpath);
  const cfg = Array.isArray(parsed?.config) ? parsed.config[0] : null;
  if (!cfg || typeof cfg !== 'string') return null;
  const normalized = path.normalize(cfg);
  return fs.existsSync(normalized) ? normalized : null;
}

function buildManifestObject(exeName = 'ListOfWorld.exe') {
  return {
    source: 'builtin',
    applications: [
      {
        app_key: APP_KEY,
        launch_type: 'binary',
        binary_path_windows: exeName,
        arguments: CLOSE_ARG,
        is_dashboard_overlay: true,
        strings: {
          en_us: {
            name: 'ListOfWorld',
            description: 'VRChat world collection & launcher'
          },
          zh_cn: {
            name: '世界藏书馆 (ListOfWorld)',
            description: 'VRChat 世界收藏与快速进入工具'
          }
        }
      }
    ]
  };
}

function normalizePathKey(p) {
  return path.normalize(String(p || '')).toLowerCase();
}

function getSteamVrStatus(opts = {}) {
  const configDir = resolveSteamVrConfigDir(opts);
  if (!configDir) {
    return { installed: false, configDir: null, autoLaunch: false, manifestPath: null };
  }
  const appConfigFile = path.join(configDir, 'appconfig.json');
  const appConfig = readJsonSafe(appConfigFile);
  const manifestPaths = Array.isArray(appConfig?.manifest_paths) ? appConfig.manifest_paths : [];
  const manifestPath = manifestPaths.find((p) => path.basename(String(p)).toLowerCase() === MANIFEST_FILENAME.toLowerCase()) || null;

  const vrappFiles = [
    path.join(configDir, 'vrappconfig', `${APP_KEY}.vrappconfig`),
    ...LEGACY_APP_KEYS.map((k) => path.join(configDir, 'vrappconfig', `${k}.vrappconfig`))
  ];
  let autoLaunch = false;
  for (const f of vrappFiles) {
    const cfg = readJsonSafe(f);
    if (cfg && typeof cfg.autolaunch === 'boolean') {
      autoLaunch = cfg.autolaunch;
      break;
    }
  }

  return {
    installed: true,
    configDir,
    autoLaunch: Boolean(manifestPath && autoLaunch),
    manifestPath
  };
}

/**
 * 开启或关闭「随 SteamVR 自动启动」。
 * 开启时在 exe 同级写入 ListOfWorld.vrmanifest（带 --close-with-steamvr 参数），
 * 并注册到 SteamVR 的 appconfig.json 与 vrappconfig/<app_key>.vrappconfig。
 */
function setSteamVrAutoLaunch(enabled, { exePath, ...opts } = {}) {
  const configDir = resolveSteamVrConfigDir(opts);
  if (!configDir) {
    return { ok: false, error: '未检测到 SteamVR 配置目录（请先安装并至少运行一次 SteamVR）' };
  }

  const vrappDir = path.join(configDir, 'vrappconfig');
  const vrappFile = path.join(vrappDir, `${APP_KEY}.vrappconfig`);
  const appConfigFile = path.join(configDir, 'appconfig.json');
  const appConfig = readJsonSafe(appConfigFile) || { manifest_paths: [] };
  if (!Array.isArray(appConfig.manifest_paths)) appConfig.manifest_paths = [];

  // 清理旧版临时 key（如果存在）
  for (const legacyKey of LEGACY_APP_KEYS) {
    const legacyFile = path.join(vrappDir, `${legacyKey}.vrappconfig`);
    try {
      if (fs.existsSync(legacyFile)) fs.unlinkSync(legacyFile);
    } catch { /* ignore */ }
  }

  if (enabled) {
    if (!exePath) {
      return { ok: false, error: '缺少可执行文件路径' };
    }
    const exeDir = path.dirname(exePath);
    const exeName = path.basename(exePath);
    const manifestPath = path.join(exeDir, MANIFEST_FILENAME);
    writeJsonAtomic(manifestPath, buildManifestObject(exeName));

    const targetKey = normalizePathKey(manifestPath);
    const filtered = appConfig.manifest_paths.filter((p) => {
      const base = path.basename(String(p)).toLowerCase();
      return base !== MANIFEST_FILENAME.toLowerCase() && normalizePathKey(p) !== targetKey;
    });
    filtered.push(manifestPath);
    appConfig.manifest_paths = filtered;
    writeJsonAtomic(appConfigFile, appConfig);

    const prevVrApp = readJsonSafe(vrappFile) || {};
    writeJsonAtomic(vrappFile, {
      ...prevVrApp,
      autolaunch: true,
      last_launch_time: prevVrApp.last_launch_time || '0'
    });

    return { ok: true, autoLaunch: true, manifestPath, configDir };
  }

  const prevVrApp = readJsonSafe(vrappFile) || {};
  writeJsonAtomic(vrappFile, {
    ...prevVrApp,
    autolaunch: false,
    last_launch_time: prevVrApp.last_launch_time || '0'
  });

  return { ok: true, autoLaunch: false, configDir };
}

module.exports = {
  APP_KEY,
  LEGACY_APP_KEYS,
  CLOSE_ARG,
  MANIFEST_FILENAME,
  DEFAULT_POLL_MS,
  DEFAULT_MISS_THRESHOLD,
  hasCloseWithSteamVrArg,
  parseVrServerTasklistOutput,
  isSteamVrRunning,
  createSteamVrWatcher,
  resolveSteamVrConfigDir,
  buildManifestObject,
  getSteamVrStatus,
  setSteamVrAutoLaunch
};
