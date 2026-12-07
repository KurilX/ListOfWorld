// VRChat 账号登录 + 搜索代理
// 搜索接口需要登录凭证（匿名 401 "Missing Credentials"），单世界详情匿名可读。
// 登录成功后服务端持有 authCookie（及二次登录 cookie），会话持久化在 db.json 的 settings.vrchat。
import * as store from './store.js';

const API = 'https://api.vrchat.cloud/api/1';
// WAF 实测（2026-11-30）：UA 含邮箱/contact 会被 403（waf_code 13799）；
// 纯「Mozilla/5.0 + 应用名[版本]」格式稳定通过
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) WorldCollection/0.2';

function getCreds() {
  return store.get().settings?.vrchat || null;
}

function saveCreds(creds) {
  const db = store.get();
  db.settings.vrchat = creds;
  store.save();
}

// 带会话的请求：自动附 auth cookie，401 时可选用二次登录 cookie 重试一次
async function apiFetch(path, { method = 'GET', reauth = true } = {}) {
  const creds = getCreds();
  if (!creds?.authCookie) throw new Error('未登录 VRChat 账号');

  const doFetch = (cookie) =>
    fetch(`${API}${path}`, {
      method,
      headers: {
        'User-Agent': UA,
        Accept: 'application/json',
        Cookie: `auth=${cookie}${creds.twoFactorAuth ? `; twoFactorAuth=${creds.twoFactorAuth}` : ''}`
      }
    });

  let res = await doFetch(creds.authCookie);
  if (res.status === 401 && reauth && creds.twoFactorAuth) {
    res = await doFetch(creds.twoFactorAuth);
  }
  return res;
}

// 登录：官方 2026-11 实测已弃用 PUT /auth/user（405, Allow: GET），
// 现行方式为 GET /auth/user + Basic Auth；成功后 Set-Cookie 下发 auth。
// 处理 2FA（otp/emailotp/totp）
export async function login(username, password) {
  const basic = Buffer.from(`${username}:${password}`).toString('base64');
  const res = await fetch(`${API}/auth/user`, {
    headers: {
      'User-Agent': UA,
      Accept: 'application/json',
      Authorization: `Basic ${basic}`
    }
  });

  const setCookies = res.headers.getSetCookie?.() || [];
  const pick = (name) => {
    const found = setCookies.find((c) => c.startsWith(`${name}=`));
    return found ? found.split('=')[1].split(';')[0] : null;
  };

  const body = await res.json().catch(() => ({}));

  if (res.status === 401) {
    throw new Error(body?.error?.message?.includes('Invalid') ? '账号或密码错误' : '登录被拒绝，请稍后再试');
  }

  // 需要 2FA
  if (body.requiresTwoFactorAuth) {
    const saved = { username, authCookie: pick('auth'), twoFactorAuth: null, factors: body.requiresTwoFactorAuth, savedAt: new Date().toISOString() };
    saveCreds(saved);
    return { requiresTwoFactorAuth: true, factors: body.requiresTwoFactorAuth };
  }

  if (!res.ok) throw new Error(body?.error?.message || `登录失败 (HTTP ${res.status})`);

  const authCookie = pick('auth');
  if (!authCookie) throw new Error('登录响应中未拿到凭证');
  saveCreds({ username, authCookie, twoFactorAuth: null, savedAt: new Date().toISOString() });
  return { ok: true, username, displayName: body.displayName || username };
}

export async function verify2fa(code) {
  const creds = getCreds();
  if (!creds?.authCookie) throw new Error('登录状态丢失，请重新登录');

  // 端点实测（2026-11-30）：otp/totp 走 /auth/twofactorauth/{otp,totp}verify；
  // emailOtp 官方 404 了旧 otpverify，现行端点是 /auth/twofactorauth/emailotp/verify
  const factor = Array.isArray(creds.factors) && creds.factors.length ? creds.factors[0] : 'totp';
  const endpoint =
    factor === 'emailOtp' ? '/auth/twofactorauth/emailotp/verify'
    : factor === 'otp' ? '/auth/twofactorauth/otpverify'
    : '/auth/twofactorauth/totpverify';
  const res = await fetch(`${API}${endpoint}`, {
    method: 'POST',
    headers: {
      'User-Agent': UA, 'Content-Type': 'application/json', Accept: 'application/json',
      Cookie: `auth=${creds.authCookie}`
    },
    body: JSON.stringify({ code: String(code).trim() })
  });
  const setCookies = res.headers.getSetCookie?.() || [];
  const found = setCookies.find((c) => c.startsWith('twoFactorAuth='));
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !found) throw new Error(body?.error?.message || '验证码错误或已过期');

  saveCreds({ ...creds, twoFactorAuth: found.split('=')[1].split(';')[0], factors: undefined });
  return { ok: true };
}

export async function logout() {
  const creds = getCreds();
  if (creds?.authCookie) {
    await fetch(`${API}/logout`, {
      method: 'PUT',
      headers: { 'User-Agent': UA, Accept: 'application/json', Cookie: `auth=${creds.authCookie}` }
    }).catch(() => {});
  }
  saveCreds(null);
}

export async function status() {
  const creds = getCreds();
  if (!creds?.authCookie) return { loggedIn: false };
  try {
    const res = await apiFetch('/auth/user', { reauth: true });
    if (res.status === 401) {
      saveCreds(null);
      return { loggedIn: false, expired: true };
    }
    const body = await res.json().catch(() => ({}));
    return {
      loggedIn: true,
      username: creds.username,
      displayName: body.displayName || creds.username,
      // 游戏内显示名（VRChat 的 displayName 即游戏内名）与头像
      userId: body.id || null,
      avatarUrl: body.currentAvatarThumbnailImageUrl || body.currentAvatarImageUrl || null,
      avatarImageUrl: body.currentAvatarImageUrl || null
    };
  } catch {
    return { loggedIn: false, networkError: true };
  }
}

// 拉当前账号的官方世界收藏（自动翻页），按收藏夹分组（tags[0] = worlds1-4 键）
export async function listFavorites() {
  const creds = getCreds();
  if (!creds?.authCookie) throw new Error('未登录 VRChat 账号');
  const all = [];
  for (let offset = 0; offset < 1000; offset += 50) {
    const res = await apiFetch(`/favorites?type=world&n=50&offset=${offset}`);
    if (res.status === 401) {
      saveCreds(null);
      throw new Error('VRChat 登录已过期，请重新登录');
    }
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body?.error?.message || `拉取收藏失败 (HTTP ${res.status})`);
    }
    const arr = await res.json();
    if (!Array.isArray(arr) || !arr.length) break;
    all.push(...arr);
    if (arr.length < 50) break;
  }
  // 分组：官方 tags[0] 即收藏夹键（worlds1-4），displayName 从 favorite/groups 拉
  let displayNames = {};
  try {
    const gRes = await apiFetch('/favorite/groups?type=world');
    if (gRes.ok) {
      const gArr = await gRes.json();
      (Array.isArray(gArr) ? gArr : []).forEach((g) => {
        if (g?.name) displayNames[g.name] = g.displayName || g.name;
      });
    }
  } catch { /* displayName 拉不到就用键名 */ }

  const byGroup = {};
  for (const f of all) {
    const key = (Array.isArray(f.tags) && f.tags[0]) || 'ungrouped';
    (byGroup[key] ||= []).push(f.favoriteId);
  }
  const groups = Object.entries(byGroup).map(([key, worldIds]) => ({
    key,
    name: displayNames[key] || key,
    count: worldIds.length,
    worldIds: [...new Set(worldIds)]
  }));
  return { total: all.length, groups };
}
// 搜索世界（需登录）。sort 合法值见 VRChat API：popularity/heat/trust/shuffle/random/favorites/reportScore/reportCount/publicationDate/labsPublicationDate/rating
// releaseStatus 可选 public/private（实测：browse 别人的 private 会被 403，字段本身在详情/搜索都返回）
export async function searchWorlds({ search = '', sort = 'relevance', order = 'descending', n = 12, offset = 0, releaseStatus = '' }) {
  const q = new URLSearchParams();
  if (search) q.set('search', search);
  if (sort) q.set('sort', sort);
  if (releaseStatus) q.set('releaseStatus', releaseStatus);
  q.set('order', order);
  q.set('n', String(Math.min(Math.max(Number(n) || 12, 1), 50)));
  q.set('offset', String(Math.max(Number(offset) || 0, 0)));

  const res = await apiFetch(`/worlds?${q.toString()}`);
  if (res.status === 401) {
    saveCreds(null);
    throw new Error('VRChat 登录已过期，请重新登录');
  }
  if (res.status === 403) {
    const body = await res.json().catch(() => ({}));
    const msg = body?.error?.message || '';
    // 实测：offset >= 1000 时官方返回「you've gone too far, pagination stops here」，
    // 这是分页上限而非错误，转成空结果让前端显示「已经到底了」。
    if (msg.includes('gone too far') || msg.includes('pagination')) {
      return [];
    }
    throw new Error(msg || '搜索被拒绝 (HTTP 403)');
  }
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body?.error?.message || `搜索失败 (HTTP ${res.status})`);
  }
  const arr = await res.json();
  // 实测：列表搜索接口返回的 description 恒为空字符串，只有 GET /worlds/{id} 才有完整简介。
  // 因此这里对缺失简介的条目补拉详情（并发 6，失败不影响整体）。
  const enriched = await enrichDescriptions(arr);
  return enriched.map((w) => ({
    worldId: w.id,
    worldUrl: `https://vrchat.com/world/${w.id}`,
    name: w.name,
    description: w.description || '',
    imageUrl: w.imageUrl || w.thumbnailImageUrl || '',
    authorName: w.authorName || '',
    capacity: typeof w.capacity === 'number' ? w.capacity : null,
    occupancy: typeof w.occupancy === 'number' ? w.occupancy : 0,
    heat: typeof w.heat === 'number' ? w.heat : null,
    labs: !!w.labsPublicationDate,
    releaseStatus: w.releaseStatus === 'private' ? 'private' : 'public',
    // 官方 tags 原样返回（含 author_tag_*/system_*/admin_* 前缀），前端负责清洗展示
    tags: Array.isArray(w.tags) ? w.tags : []
  }));
}

// 批量补齐简介：列表接口不含 description，逐条打详情接口（限并发，单条失败忽略）
export async function enrichDescriptions(worlds, concurrency = 6) {
  const need = worlds.filter((w) => !w.description);
  if (need.length === 0) return worlds;

  const detailCache = new Map();
  const queue = [...need];

  async function worker() {
    while (queue.length) {
      const w = queue.shift();
      try {
        const res = await apiFetch(`/worlds/${w.id}`);
        if (!res.ok) continue;
        const d = await res.json();
        if (d?.description) detailCache.set(w.id, d.description);
      } catch { /* 单条失败忽略 */ }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, need.length) }, worker));

  return worlds.map((w) => (detailCache.has(w.id) ? { ...w, description: detailCache.get(w.id) } : w));
}

// 单世界详情（供搜索结果补简介用）
export async function worldDetail(worldId) {
  const res = await apiFetch(`/worlds/${worldId}`);
  if (res.status === 401) {
    saveCreds(null);
    throw new Error('VRChat 登录已过期，请重新登录');
  }
  if (!res.ok) throw new Error(`获取世界详情失败 (HTTP ${res.status})`);
  return res.json();
}

// 解析「在 VRChat 中打开」要用的 location。
//
// 背景（实测结论，2026-12-07）：
//   vrchat://launch 的 id 参数必须是 `<worldId>:<instanceId>`，
//   只给 worldId 时 VRChat 的 ApiWorldInstance.Init 会抛 IndexOutOfRangeException，
//   连世界页都不会打开——表现就是「跟 VRChat 进程完全没联动」。
//   给了 instanceId（哪怕是个新号）才会正常跳到游戏内的世界详情页。
//
// 实例从哪来：
//   1. 优先用该世界当前真实在线的公共实例（在线人数最多的那个），
//      这样游戏里看到的是真实房间、点「加入」就能进；
//   2. 没有在线实例（或未登录查不到）时，合成一个合法的公共实例号
//      （公共世界任意实例号都有效，有人加入时 VRChat 会就地创建）。
const REGION_POOL = ['us', 'use', 'eu', 'jp'];

function syntheticInstanceId() {
  const num = Math.floor(10000 + Math.random() * 90000);
  const region = REGION_POOL[Math.floor(Math.random() * REGION_POOL.length)];
  return `${num}~region(${region})`;
}

/**
 * 给一个 worldId 找出可用的 launch location。
 * @returns {Promise<{location: string, instanceId: string, source: 'live'|'synthetic'}>}
 */
export async function resolveLaunchLocation(worldId) {
  const fallback = () => {
    const instanceId = syntheticInstanceId();
    return { location: `${worldId}:${instanceId}`, instanceId, source: 'synthetic' };
  };

  const creds = getCreds();
  if (!creds?.authCookie) return fallback();

  try {
    const res = await apiFetch(`/worlds/${worldId}`);
    if (!res.ok) return fallback();
    const body = await res.json();
    const list = Array.isArray(body?.instances) ? body.instances : [];
    // 元素形如 ["47997~region(jp)", 6, {ja:1}]
    const rooms = list
      .filter((it) => Array.isArray(it) && typeof it[0] === 'string' && it[0])
      .map((it) => ({ instanceId: it[0], occupants: Number(it[1]) || 0 }))
      .sort((a, b) => b.occupants - a.occupants);
    if (!rooms.length) return fallback();
    const best = rooms[0];
    return { location: `${worldId}:${best.instanceId}`, instanceId: best.instanceId, source: 'live' };
  } catch {
    return fallback();
  }
}
