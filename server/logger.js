// 操作日志：JSONL 追加写入，默认落在「安装目录/logs」（不写 C 盘用户目录）
// 目录选择优先级：
//   1. 环境变量 LOG_DIR（显式指定，最高优先）
//   2. 安装目录/logs（exe 同级；绿色版/自定义安装到 D: 等非系统盘时就是这里）
//   3. 若安装目录不可写（如装在 Program Files 需管理员权限），回退到非 C 盘的可写位置，
//      实在找不到才落到数据目录，并在日志开头记录实际路径与降级原因
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

let logDir = null;
let logFile = null;
let currentLevel = 'info';
let initialized = false;
let fallbackReason = null;

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

function tryWriteProbe(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, '.write-probe');
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

// 找一个非 C 盘的可写候选目录
function findNonSystemDriveCandidate() {
  const candidates = [];
  // 1) 进程所在盘（exe 所在盘）根目录下的一个子目录
  const exeDir = process.env.APP_EXE_DIR;
  if (exeDir) {
    const drive = path.parse(exeDir).root;
    if (drive && !/^[cC]:/.test(drive)) {
      candidates.push(path.join(drive, 'ListOfWorld-Logs'));
    }
  }
  // 2) 任意非 C 盘的数据盘
  for (const d of ['D:', 'E:', 'F:', 'G:']) {
    if (fs.existsSync(d + path.sep)) candidates.push(path.join(d, 'ListOfWorld-Logs'));
  }
  for (const c of candidates) {
    if (tryWriteProbe(c)) return c;
  }
  return null;
}

function isOnSystemDrive(p) {
  if (!p) return false;
  const drive = path.parse(path.resolve(p)).root;
  return /^[cC]:/.test(drive);
}

export function initLogger() {
  if (initialized) return { dir: logDir, file: logFile, fallbackReason };
  initialized = true;

  const explicit = process.env.LOG_DIR;
  // 开发模式直接 `node server/index.js` 时没有 APP_EXE_DIR，用进程工作目录（项目根）代替"安装目录"
  const exeDir = process.env.APP_EXE_DIR || process.cwd();

  let picked = null;

  // 1) 显式指定优先
  if (explicit) {
    if (tryWriteProbe(explicit)) picked = explicit;
    else fallbackReason = `指定的 LOG_DIR 不可写: ${explicit}`;
  }

  // 2) 首选安装目录/logs —— 但若安装目录在 C 盘，则优先换到非系统盘（用户要求不写 C 盘）
  if (!picked && exeDir) {
    const installLogs = path.join(exeDir, 'logs');
    if (!isOnSystemDrive(exeDir)) {
      if (tryWriteProbe(installLogs)) picked = installLogs;
      else fallbackReason = `安装目录不可写: ${installLogs}`;
    } else {
      // 安装在 C 盘（如默认的 %LOCALAPPDATA%\Programs）：优先非系统盘
      const alt = findNonSystemDriveCandidate();
      if (alt) {
        picked = alt;
        fallbackReason = '安装目录位于 C 盘，已改用非系统盘以确保日志不写入 C 盘';
      } else if (tryWriteProbe(installLogs)) {
        // 没有其他盘可用时才落回安装目录，并明确告知
        picked = installLogs;
        fallbackReason = '未找到可用的非系统盘，日志暂存于 C 盘安装目录，可手动迁移';
      } else {
        fallbackReason = `安装目录不可写: ${installLogs}`;
      }
    }
  }

  // 3) 兜底：非系统盘候选
  if (!picked) {
    const alt = findNonSystemDriveCandidate();
    if (alt) {
      picked = alt;
      fallbackReason = fallbackReason || '安装目录不可用，已回退到非系统盘';
    }
  }

  // 4) 最后兜底：数据目录（可能是 C 盘，会明确标注）
  if (!picked) {
    const dataDir = process.env.DATA_DIR || path.join(process.cwd(), 'data');
    picked = path.join(dataDir, 'logs');
    tryWriteProbe(picked);
    fallbackReason = (fallbackReason ? fallbackReason + '；' : '') + '无法使用安装目录/非系统盘，已落到数据目录';
  }

  logDir = picked;

  // 每次启动一个文件，方便按次发给排查者
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  logFile = path.join(logDir, `app-${stamp}.jsonl`);

  write('info', 'logger.init', {
    pid: process.pid,
    platform: process.platform,
    nodeVersion: process.version,
    appVersion: process.env.APP_VERSION || null,
    exeDir: exeDir || null,
    resolvedLogDir: logDir,
    fallbackReason
  });

  return { dir: logDir, file: logFile, fallbackReason };
}

function write(level, event, data) {
  if ((LEVELS[level] || 20) < (LEVELS[currentLevel] || 20)) return;
  const line = JSON.stringify({
    t: new Date().toISOString(),
    level,
    event,
    data: sanitize(data)
  });
  try {
    if (!logFile) return;
    fs.appendFileSync(logFile, line + '\n', 'utf8');
  } catch (err) {
    // 日志写失败不能影响主流程
    console.error('[logger] 写日志失败:', err.message);
  }
}

// 递归脱敏：密码/令牌类字段一律打码
const SENSITIVE_KEYS = /^(password|passwd|pwd|token|authCookie|twoFactorAuth|code|otp|secret|authorization|cookie)$/i;
function sanitize(obj, depth = 0) {
  if (obj == null || depth > 6) return obj;
  if (Array.isArray(obj)) return obj.slice(0, 50).map((v) => sanitize(v, depth + 1));
  if (typeof obj === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
      if (SENSITIVE_KEYS.test(k)) { out[k] = '***masked***'; continue; }
      out[k] = sanitize(v, depth + 1);
    }
    return out;
  }
  if (typeof obj === 'string' && obj.length > 2000) return obj.slice(0, 2000) + '…(truncated)';
  return obj;
}

export function log(level, event, data) {
  write(level, event, data);
}

export function info(event, data) { write('info', event, data); }
export function warn(event, data) { write('warn', event, data); }
export function error(event, data) { write('error', event, data); }

export function setLevel(level) {
  if (LEVELS[level]) currentLevel = level;
}

export function getLogInfo() {
  if (!logDir) initLogger();
  let files = [];
  try {
    files = fs
      .readdirSync(logDir)
      .filter((f) => f.endsWith('.jsonl'))
      .map((f) => {
        const st = fs.statSync(path.join(logDir, f));
        return { name: f, size: st.size, mtime: st.mtime.toISOString() };
      })
      .sort((a, b) => b.mtime.localeCompare(a.mtime));
  } catch { /* ignore */ }
  return {
    dir: logDir,
    file: logFile,
    files,
    fallbackReason,
    level: currentLevel
  };
}

// HTTP 请求日志中间件（排除日志接口自身，避免递归）
export function requestLogger(req, res, next) {
  const start = Date.now();
  const { method, originalUrl } = req;

  // 不记录日志相关接口本身，避免自己记自己
  if (originalUrl.startsWith('/api/logs') || originalUrl === '/api/log') {
    return next();
  }

  res.on('finish', () => {
    const ms = Date.now() - start;
    const entry = {
      method,
      path: originalUrl,
      status: res.statusCode,
      ms,
      ip: req.ip,
      ua: (req.headers['user-agent'] || '').slice(0, 120)
    };
    // 只记录写操作和慢请求的 body，读请求记录太多
    if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(method)) {
      entry.body = summarizeBody(originalUrl, req.body);
    }
    const level = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info';
    write(level, 'http.request', entry);
  });

  next();
}

// 请求体摘要：只保留关键字段，避免把大文本/凭据写进去
function summarizeBody(url, body) {
  if (!body || typeof body !== 'object') return undefined;
  if (url.startsWith('/api/vrchat/login')) return { note: '登录请求（凭据已忽略）' };
  if (url.startsWith('/api/vrchat/2fa')) return { note: '2FA 验证码（已忽略）' };

  const out = {};
  for (const k of ['listId', 'groupId', 'worldId', 'url', 'name', 'id', 'target', 'count', 'text']) {
    if (body[k] !== undefined) {
      if (k === 'text' || k === 'url') out[k] = String(body[k]).slice(0, 200);
      else out[k] = body[k];
    }
  }
  if (Array.isArray(body.tags)) out.tagsCount = body.tags.length;
  return out;
}
