// 跨进程共享数据锁：Electron 与 Tauri 版共用同一份 db.json 时，
// 保证同一时间只有一个版本在运行。锁文件放在共享数据目录中，
// 进程异常退出后可根据 PID 是否存活自动清理过期锁。
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const LOCK_FILE_NAME = 'listofworld.lock';

function readLockInfo(lockFile) {
  try {
    const info = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
    return info && typeof info === 'object' ? info : null;
  } catch {
    return null;
  }
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM 表示进程存在但无权访问，同样视为存活
    return err && err.code === 'EPERM';
  }
}

function createLockFile(lockFile, payload) {
  const tmp = `${lockFile}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    fs.writeFileSync(tmp, payload, { flag: 'wx' });
    try {
      // 先写内容再硬链接：锁文件出现时内容已经完整
      fs.linkSync(tmp, lockFile);
      return true;
    } catch (err) {
      if (err && err.code === 'EEXIST') return false;
      // 某些文件系统不支持硬链接，回退到独占创建
      try {
        const fd = fs.openSync(lockFile, 'wx');
        try {
          fs.writeFileSync(fd, payload);
        } finally {
          fs.closeSync(fd);
        }
        return true;
      } catch (err2) {
        if (err2 && err2.code === 'EEXIST') return false;
        throw err2;
      }
    }
  } finally {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* ignore */
    }
  }
}

function releaseSharedLock(lockFile, token) {
  const info = readLockInfo(lockFile);
  if (!info || info.token !== token) return;
  try {
    fs.unlinkSync(lockFile);
  } catch {
    /* ignore */
  }
}

/**
 * 尝试获取共享数据目录的跨进程锁。
 * @param {string} dataDir 共享数据目录
 * @param {string} appName 当前应用标识，例如 'electron' / 'tauri'
 */
function acquireSharedLock(dataDir, appName) {
  fs.mkdirSync(dataDir, { recursive: true });
  const lockFile = path.join(dataDir, LOCK_FILE_NAME);
  const token = crypto.randomUUID();
  const payload = JSON.stringify({
    pid: process.pid,
    app: appName,
    token,
    startedAt: new Date().toISOString()
  });

  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (createLockFile(lockFile, payload)) {
      return {
        acquired: true,
        file: lockFile,
        info: { pid: process.pid, app: appName },
        release: () => releaseSharedLock(lockFile, token)
      };
    }

    const info = readLockInfo(lockFile);
    if (info && isPidAlive(info.pid)) {
      return { acquired: false, file: lockFile, info };
    }

    // 锁内容损坏或持有进程已退出：清理过期锁后重试
    try {
      fs.unlinkSync(lockFile);
    } catch {
      /* ignore */
    }
  }

  return { acquired: false, file: lockFile, info: readLockInfo(lockFile) };
}

function formatBusyMessage(info) {
  const who = info && info.app === 'tauri'
    ? 'Tauri 版'
    : info && info.app === 'electron'
      ? 'Electron 版'
      : '另一个实例';
  return `另一个版本正在运行（${who}正在占用共享数据）。\n请先关闭它，再启动本程序。`;
}

module.exports = { acquireSharedLock, formatBusyMessage, LOCK_FILE_NAME };
