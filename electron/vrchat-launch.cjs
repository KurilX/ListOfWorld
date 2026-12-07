// VRChat 世界跳转：把 vrchat://launch URL 投递给「已经在运行」的 VRChat 客户端。
//
// 官方/VRCX 的做法（源码比对结论）：
//   1. 首选：连命名管道 \\.\pipe\VRChatURLLaunchPipe，把 launch URL 直接写进去，
//      运行中的 VRChat 收到后在游戏内弹窗（不启动任何新进程）。
//   2. 回退：调 launch.exe 并把 attach=1 加进 URL，让 launch.exe 自己转发给已运行实例。
//   3. 再回退：交给系统协议处理器（可能冷启动新窗口，仅作最后兜底）。
//
// 本模块只依赖 Node 内置模块（net / child_process / fs / path），方便单测。

const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { execFile } = require('node:child_process');

const PIPE_NAME = 'VRChatURLLaunchPipe';
const PIPE_PATH = `\\\\.\\pipe\\${PIPE_NAME}`;

// Windows 上 VRChat 的默认安装位置（Steam 常见路径）
const COMMON_VRCHAT_DIRS = [
  'C:\\Program Files (x86)\\Steam\\steamapps\\common\\VRChat',
  'C:\\Program Files\\Steam\\steamapps\\common\\VRChat',
  'D:\\SteamLibrary\\steamapps\\common\\VRChat',
  'D:\\Steam\\steamapps\\common\\VRChat',
  'E:\\SteamLibrary\\steamapps\\common\\VRChat',
  'E:\\Steam\\steamapps\\common\\VRChat'
];

/**
 * 方案 B：通过命名管道把 launch URL 投递给运行中的 VRChat。
 * @param {string} launchUrl 形如 vrchat://launch?...&attach=1
 * @param {number} timeoutMs 连接+回执超时
 * @returns {Promise<{ok: boolean, reason?: string}>}
 */
function sendViaPipe(launchUrl, timeoutMs = 1500) {
  return new Promise((resolve) => {
    let socket = null;
    let settled = false;
    let timer = null;

    const done = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try { socket?.destroy(); } catch { /* ignore */ }
      resolve(result);
    };

    timer = setTimeout(() => done({ ok: false, reason: 'pipe-timeout' }), timeoutMs);

    try {
      socket = net.connect(PIPE_PATH);
    } catch (err) {
      return done({ ok: false, reason: `pipe-connect-failed: ${err.message}` });
    }

    socket.on('connect', () => {
      // VRCIPC 的协议：写 UTF-8 的 URL 字节流，然后读 1 字节回执（1 = 成功）
      try {
        socket.write(Buffer.from(launchUrl, 'utf8'));
      } catch (err) {
        return done({ ok: false, reason: `pipe-write-failed: ${err.message}` });
      }
    });

    socket.once('data', (buf) => {
      const code = buf && buf.length ? buf[0] : 0;
      if (code === 1) done({ ok: true, via: 'pipe' });
      else done({ ok: false, reason: `pipe-rejected: ${code}` });
    });

    socket.on('error', (err) => {
      // 游戏没开时这里是 ENOENT / ECONNREFUSED，属于预期情况，交给上层回退
      done({ ok: false, reason: `pipe-error: ${err.code || err.message}` });
    });

    socket.on('close', () => {
      // 没收到回执就关闭：视为失败，交给上层回退
      done({ ok: false, reason: 'pipe-closed-without-receipt' });
    });
  });
}

/**
 * 找到本机 VRChat 的 launch.exe：先看注册表（官方安装会写），再看常见路径。
 * 找不到返回 null。
 */
function findVrchatLauncher(exec = execFile) {
  // 1) 从注册表读 vrchat:// 协议处理器路径
  const regCandidates = [
    ['reg', ['query', 'HKCR\\vrchat\\shell\\open\\command', '/ve']],
    ['reg', ['query', 'HKCU\\Software\\Classes\\vrchat\\shell\\open\\command', '/ve']]
  ];
  // 同步查注册表会让主线程卡住，这里用同步 execFile 的替代：交给调用方异步
  // 为了简单可靠，这里只做路径探测；注册表查询在 findVrchatLauncherAsync 里做
  for (const dir of COMMON_VRCHAT_DIRS) {
    const exe = path.join(dir, 'launch.exe');
    try {
      if (fs.existsSync(exe)) return exe;
    } catch { /* ignore */ }
  }
  return null;
}

/**
 * 异步版：注册表 + 常见路径，双保险。
 */
function findVrchatLauncherAsync() {
  return new Promise((resolve) => {
    execFile('reg', ['query', 'HKCR\\vrchat\\shell\\open\\command', '/ve'], { windowsHide: true }, (err, stdout) => {
      if (!err && stdout) {
        // 输出形如：    (默认)    REG_SZ    "...\VRChat\launch.exe" "%1"
        const m = stdout.match(/"([^"]*[Vv][Rr][Cc][Hh][Aa][Tt][^"]*launch\.exe)"/);
        if (m) {
          try {
            if (fs.existsSync(m[1])) return resolve(m[1]);
          } catch { /* ignore */ }
        }
      }
      resolve(findVrchatLauncher());
    });
  });
}

/**
 * 方案 A：调用 launch.exe 并把 attach=1 带上，让它转发给已运行实例。
 * opts.resolveLauncher 可注入（测试用），默认走注册表 + 常见路径探测。
 */
async function sendViaLauncher(launchUrl, { exec = execFile, resolveLauncher = findVrchatLauncherAsync } = {}) {
  const launcher = await resolveLauncher();
  if (!launcher) return { ok: false, reason: 'launch.exe-not-found' };

  const url = withAttach(launchUrl);
  return new Promise((resolve) => {
    exec(url ? launcher : launcher, [url], { windowsHide: true, timeout: 5000 }, (err) => {
      // launch.exe 转发后会自行退出，退出码不可靠，能启动即视为成功
      if (err && err.code === 'ENOENT') return resolve({ ok: false, reason: 'launch.exe-ENOENT' });
      resolve({ ok: true, via: 'launcher', launcher });
    });
  });
}

/** 确保 URL 带 attach=1 */
function withAttach(launchUrl) {
  if (!launchUrl) return launchUrl;
  if (/[?&]attach=1(&|$)/.test(launchUrl)) return launchUrl;
  return launchUrl.includes('?') ? `${launchUrl}&attach=1` : `${launchUrl}?attach=1`;
}

/**
 * 统一入口：优先管道（B），失败回退 launch.exe + attach=1（A）。
 * @param {string} launchUrl
 * @param {{exec?: Function, tryPipe?: Function}} opts 便于单测注入
 */
async function openInRunningVrchat(launchUrl, opts = {}) {
  const url = withAttach(launchUrl);

  // B：命名管道直接投递
  const pipeResult = await (opts.tryPipe || sendViaPipe)(url).catch((err) => ({
    ok: false,
    reason: `pipe-threw: ${err.message}`
  }));
  if (pipeResult.ok) return { ok: true, via: 'pipe' };

  // A：launch.exe + attach=1
  const launcherResult = await sendViaLauncher(url, opts).catch((err) => ({
    ok: false,
    reason: `launcher-threw: ${err.message}`
  }));  if (launcherResult.ok) return { ok: true, via: 'launcher', launcher: launcherResult.launcher };

  // 都不行：把原因带回去，由调用方决定是否退回系统协议（会冷启动）
  return {
    ok: false,
    via: 'none',
    pipeReason: pipeResult.reason,
    launcherReason: launcherResult.reason
  };
}

module.exports = {
  PIPE_NAME,
  PIPE_PATH,
  withAttach,
  sendViaPipe,
  sendViaLauncher,
  findVrchatLauncher,
  findVrchatLauncherAsync,
  openInRunningVrchat
};
