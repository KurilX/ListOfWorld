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
// ---------------------------------------------------------------------------
// 实测结论（2026-12-07，用 VRChat 客户端日志 + 游戏内截图双向确认）：
//   vrchat://launch 的 id 必须是 `<worldId>:<instanceId>`。
//   · id=wrld_xxx              → VRChat 抛 IndexOutOfRangeException，界面完全不动
//                                （这就是「跟 VRChat 进程没有任何联动」的真因）
//   · id=wrld_xxx:             → 同样不动
//   · id=wrld_xxx:99999        → 正常跳到游戏内该世界的详情页
//   · id=wrld_xxx:12345~region(us) → 同上
//   所以 location 一定要带 instance 部分；实例从后端 /api/vrchat/launch-url 拿
//   （优先真实在线实例，没有就合成一个合法的公共实例号）。
//
// 浏览器版同样走这个后端接口，所以两条路的行为一致。
export function vrchatLaunchUrl(worldId, { ref = 'listofworld', shortName = '', instanceId = '', attach = true } = {}) {
  const id = parseWorldId(worldId);
  if (!id) return null;
  // 没有 instanceId 时不拼 location——这种 URL 客户端会直接报错，不如让调用方走后端解析
  if (!instanceId) return null;
  const location = `${id}:${instanceId}`;
  // 不能用 URLSearchParams：它会把 `:` 编码成 %3A、`~` 编码成 %7E，
  // VRChat 收到后切不出 worldId/instanceId，表现和没传实例一样（界面不动）。
  // 这里手动拼，只转义真正会破坏 query 的字符。
  const enc = (v) => String(v).replace(/[&?#+%\s]/g, (c) => encodeURIComponent(c));
  const parts = [];
  if (ref) parts.push(`ref=${enc(ref)}`);
  parts.push(`id=${enc(location)}`);
  if (shortName) parts.push(`shortName=${enc(shortName)}`);
  if (attach) parts.push('attach=1');
  return `vrchat://launch?${parts.join('&')}`;
}

// 真正把游戏拉起来。
// 先向后端要一个合法的 launchUrl（带 instance），再交给主进程投递。
export async function openInVrchat(worldId) {
  const id = parseWorldId(worldId);
  if (!id) return { ok: false, error: '世界 ID 无效' };

  // 1) 后端解析出可用实例并拼好 launchUrl
  let launchUrl = null;
  let source = null;
  try {
    const res = await fetch('/api/vrchat/launch-url', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ worldId: id })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: data.error || `解析实例失败 (${res.status})` };
    launchUrl = data.launchUrl;
    source = data.source;
  } catch (e) {
    return { ok: false, error: `解析实例失败：${e.message}` };
  }
  if (!launchUrl) return { ok: false, error: '没有拿到可用的启动链接' };

  // 2) 投递：Electron 走主进程（管道 → launch.exe → 系统协议），浏览器走系统协议
  if (window.electronAPI?.launchVrchat) {
    const r = await window.electronAPI.launchVrchat(launchUrl);
    if (r?.ok === false) return { ok: false, error: r.error || '启动失败' };
    return { ok: true, url: launchUrl, via: r.via, source, degraded: !!r.degraded, detail: r.detail };
  }
  try {
    window.location.href = launchUrl;
    return { ok: true, url: launchUrl, source, browser: true };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}
