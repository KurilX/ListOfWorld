// 世界链接 / ID 解析（前端用，逻辑与 server/scraper.js 的 parseWorldId 保持一致）
// 支持：
//   https://vrchat.com/world/wrld_xxx
//   https://vrchat.com/home/world/wrld_xxx
//   https://vrch.at/wrld_xxx          （官网短链）
//   wrld_xxx / world_xxx              （裸 ID）
// 注意：从「一大段文字」里提取用 WORLD_ID_RE，从「单个链接」里提取用 parseWorldId。

const UUID_RE = /(?:wrld|world)_[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/;
// 宽松版：允许非标准 UUID（历史数据里有），从整段文本里抓所有 ID
export const WORLD_ID_RE = /(?:wrld|world)_[\w-]+/g;

export function extractWorldIds(text) {
  if (!text) return [];
  return [...new Set(String(text).match(WORLD_ID_RE) || [])];
}

export function parseWorldId(input) {
  if (!input) return null;
  const s = String(input).trim();
  const m = s.match(UUID_RE);
  if (m) return m[0];
  const m2 = s.match(/vrchat\.com\/(?:world|home\/world)\/((?:wrld|world)_[\w-]+)/);
  if (m2) return m2[1];
  // vrch.at 短链
  const m3 = s.match(/vrch\.at\/((?:wrld|world)_[\w-]+)/);
  if (m3) return m3[1];
  if (/^(?:wrld|world)_[\w-]+$/.test(s)) return s;
  return null;
}

// 判断一段文本里是否含有「VRChat 世界」链接/ID（用于剪贴板自动识别）
export function hasWorldLink(text) {
  return extractWorldIds(text).length > 0;
}

// 剪贴板里「像一次复制来的世界链接」才提示：避免长文本里偶然出现的 ID 误触发
export function isClipboardWorldLink(text) {
  if (!text) return false;
  const t = String(text).trim();
  if (!t || /\s/.test(t) || t.length > 200) return false;
  if (/^(?:wrld|world)_[\w-]+$/.test(t)) return true;
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(t) ? t : `https://${t}`);
    const host = u.hostname.toLowerCase();
    if (!(host === 'vrchat.com' || host.endsWith('.vrchat.com') || host === 'vrch.at')) return false;
    return !!(u.pathname.match(/\/(?:home\/)?world\/(?:wrld|world)_[\w-]+/i) || u.pathname.match(/^\/(?:wrld|world)_[\w-]+/i));
  } catch {
    return false;
  }
}

export function worldUrl(worldId) {
  return `https://vrchat.com/world/${worldId}`;
}

// 「在 VRChat 里打开」用的自定义协议链接。
// 官方/VRCX 的做法（源码比对）：launch URL 必须带 attach=1，launch.exe 才会把请求
// 转发给「已经在运行」的客户端；不带 attach 时 launch.exe 会冷启动一个新的游戏窗口。
//
// location 的完整格式是 `<worldId>:<instanceId>`（如 wrld_xxx:12345~region(us)），
// 只传 worldId 会让游戏进入该世界的默认公共实例，而不是指定实例。
export function vrchatLaunchUrl(worldId, { ref = 'listofworld', shortName = '', instanceId = '', attach = true } = {}) {
  const id = parseWorldId(worldId);
  if (!id) return null;
  const location = instanceId ? `${id}:${instanceId}` : id;
  const q = new URLSearchParams();
  if (ref) q.set('ref', ref);
  q.set('id', location);
  if (shortName) q.set('shortName', shortName);
  if (attach) q.set('attach', '1');
  return `vrchat://launch?${q.toString()}`;
}

// 真正把游戏拉起来。
// Electron：交给主进程（优先命名管道投递给已运行客户端，失败回退 launch.exe + attach=1）
// 浏览器：用 location.href 触发协议，系统会弹出「是否打开 VRChat」
export async function openInVrchat(worldId, opts = {}) {
  const url = vrchatLaunchUrl(worldId, opts);
  if (!url) return { ok: false, error: '世界 ID 无效' };
  if (window.electronAPI?.launchVrchat) {
    const r = await window.electronAPI.launchVrchat(url);
    if (r?.ok === false) return { ok: false, error: r.error || '启动失败' };
    return { ok: true, url, via: r.via, degraded: !!r.degraded, detail: r.detail };
  }
  try {
    window.location.href = url;
    return { ok: true, url, browser: true };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}
