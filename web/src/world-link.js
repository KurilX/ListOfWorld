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
// 原理：VRChat 安装时注册了 vrchat:// 协议（注册表 HKLM\Software\Classes\vrchat，
// 指向 launch.exe "%1"），官网详情页的「Open in VRChat」就是让浏览器打开一个
// vrchat://launch?ref=...&id=wrld_xxx 链接，由系统交给 launch.exe 处理，
// launch.exe 再把游戏拉起来并直接进这个世界的公共实例。
// 我们这边生成同构链接，于是「世界列表 / 详情」里也能一键跳进游戏。
export function vrchatLaunchUrl(worldId, { ref = 'listofworld', shortName = '' } = {}) {
  const id = parseWorldId(worldId);
  if (!id) return null;
  const q = new URLSearchParams();
  if (ref) q.set('ref', ref);
  q.set('id', id);
  if (shortName) q.set('shortName', shortName);
  return `vrchat://launch?${q.toString()}`;
}

// 真正把游戏拉起来。
// Electron：交给主进程 shell.openExternal（浏览器里打开自定义协议会被拦截）
// 浏览器：用 location.href 触发协议，系统会弹出「是否打开 VRChat」
export async function openInVrchat(worldId) {
  const url = vrchatLaunchUrl(worldId);
  if (!url) return { ok: false, error: '世界 ID 无效' };
  if (window.electronAPI?.launchVrchat) {
    const r = await window.electronAPI.launchVrchat(url);
    return r?.ok === false ? { ok: false, error: r.error || '启动失败' } : { ok: true, url };
  }
  try {
    window.location.href = url;
    return { ok: true, url, browser: true };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}
