// VRChat 世界情报抓取：优先官方 API，失败则回退爬 VRChat 网页
// 支持输入：
//   https://vrchat.com/world/wrld_xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
//   https://vrchat.com/home/world/wrld_xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
//   纯 worldId（wrld_ 开头；world_ 前缀也兼容）
const ID_RE = /(?:wrld|world)_[0-9a-zA-Z-]+/;
const UUID_RE = /(?:wrld|world)_[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/;

export function parseWorldId(input) {
  if (!input) return null;
  const s = String(input).trim();
  const m = s.match(UUID_RE);
  if (m) return m[0];
  // 容错：非标准 UUID 的 worldId
  const m2 = s.match(/vrchat\.com\/(?:world|home\/world)\/((?:wrld|world)_[\w-]+)/);
  if (m2) return m2[1];
  if (/^(?:wrld|world)_[\w-]+$/.test(s)) return s;
  return null;
}

async function fetchJson(url, timeoutMs = 15000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) WorldCollection/0.2',
        'Accept': 'application/json, text/plain, */*'
      }
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchText(url, timeoutMs = 15000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) WorldCollection/0.2',
        'Accept': 'text/html,*/*'
      }
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

function decodeEntities(s) {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'");
}

// 从页面 HTML 里尽力扒 og 标签 / title（官网页面是 SPA，成功率一般，作为兜底）
function scrapeHtml(html) {
  const pick = (prop) => {
    const re = new RegExp(
      `<meta[^>]+(?:property|name)=["'](?:${prop})["'][^>]+content=["']([^"']+)["']`,
      'i'
    );
    const re2 = new RegExp(
      `<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["'](?:${prop})["']`,
      'i'
    );
    const m = html.match(re) || html.match(re2);
    return m ? decodeEntities(m[1]) : null;
  };
  const title = html.match(/<title[^>]*>([^<]+)<\/title>/i);
  return {
    name: pick('og:title') || (title ? decodeEntities(title[1]) : null),
    description: pick('og:description') || pick('description'),
    imageUrl: pick('og:image')
  };
}

export async function fetchWorldInfo(input) {
  const worldId = parseWorldId(input);
  if (!worldId) {
    throw new Error(
      '无法识别世界 ID。请粘贴形如 https://vrchat.com/world/wrld_xxx 的链接或 wrld_ 开头的世界 ID'
    );
  }

  const result = {
    worldId,
    worldUrl: `https://vrchat.com/world/${worldId}`,
    name: null,
    description: null,
    imageUrl: null,
    authorName: null,
    capacity: null,
    tags: [],
    releaseStatus: null,
    source: null
  };

  // 1) 官方 API（匿名可读）
  try {
    const api = await fetchJson(`https://api.vrchat.cloud/api/1/worlds/${worldId}`);
    if (api && api.name) {
      result.name = api.name;
      result.description = api.description || null;
      result.imageUrl = api.imageUrl || api.thumbnailImageUrl || null;
      result.authorName = api.authorName || null;
      result.capacity = typeof api.capacity === 'number' ? api.capacity : null;
      result.tags = Array.isArray(api.tags) ? api.tags : [];
      result.releaseStatus = api.releaseStatus === 'private' ? 'private' : 'public';
      result.source = 'vrchat-api';
      return result;
    }
  } catch (err) {
    console.warn(`[scraper] API 抓取失败(${worldId}): ${err.message}，回退网页爬取`);
  }

  // 2) 回退：爬官网页面 meta 标签
  try {
    const html = await fetchText(result.worldUrl);
    const meta = scrapeHtml(html);
    result.name = meta.name || worldId;
    result.description = meta.description || null;
    result.imageUrl = meta.imageUrl || null;
    result.source = 'vrchat-web';
  } catch (err) {
    console.warn(`[scraper] 网页抓取失败(${worldId}): ${err.message}`);
  }

  if (!result.name) {
    throw new Error(`抓取失败：无法从 VRChat 获取「${worldId}」的信息（网络或页面变动），可保存后手动补全`);
  }
  return result;
}
