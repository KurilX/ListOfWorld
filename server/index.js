import express from 'express';
import compression from 'compression';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as store from './store.js';
import { fetchWorldInfo, parseWorldId } from './scraper.js';
import * as vrchat from './vrchat.js';
import { initLogger, requestLogger, info as logInfo, warn as logWarn, error as logError, getLogInfo } from './logger.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 5182);

const app = express();
initLogger();
app.use(compression()); // gzip：JSON/静态资源压缩率通常 3-5 倍（必须最先注册）
app.use(express.json({ limit: '2mb' }));
app.use(requestLogger); // 操作日志：记录每个 API 调用

store.load();

// ---------- 设置 ----------
// 包含 capture（捕获）与 steamvr（SteamVR 联动）设置。
// 用 PATCH 做局部合并，避免前端漏传字段把设置冲掉。
app.get('/api/settings', (req, res) => {
  const db = store.get();
  res.json({
    capture: db.settings.capture,
    steamvr: db.settings.steamvr,
    dataDir: process.env.DATA_DIR || null
  });
});

app.patch('/api/settings', (req, res) => {
  const db = store.get();
  const body = req.body || {};
  let changed = false;
  if (body.capture && typeof body.capture === 'object') {
    const next = { ...db.settings.capture };
    const boolKeys = ['enabled', 'clipboard', 'browser', 'autoImport', 'followView'];
    for (const k of boolKeys) {
      if (typeof body.capture[k] === 'boolean') next[k] = body.capture[k];
    }
    // 固定落点：listId 必须存在；groupId 允许空（未分组）
    if (typeof body.capture.listId === 'string') {
      if (body.capture.listId && !db.lists.some((l) => l.id === body.capture.listId)) {
        return res.status(400).json({ error: '目标列表不存在' });
      }
      next.listId = body.capture.listId || '';
    }
    if (body.capture.groupId !== undefined) {
      const gid = body.capture.groupId || null;
      if (gid) {
        const list = db.lists.find((l) => l.id === (next.listId || db.lists[0]?.id));
        if (!list || !(list.groups || []).some((g) => g.id === gid)) {
          return res.status(400).json({ error: '目标子分组不存在' });
        }
      }
      next.groupId = gid;
    }
    db.settings.capture = next;
    changed = true;
  }
  if (body.steamvr && typeof body.steamvr === 'object') {
    const nextSteamVr = { ...db.settings.steamvr };
    if (typeof body.steamvr.closeWithSteamVR === 'boolean') {
      nextSteamVr.closeWithSteamVR = body.steamvr.closeWithSteamVR;
    }
    db.settings.steamvr = nextSteamVr;
    changed = true;
  }
  if (changed) store.save();
  res.json({ capture: db.settings.capture, steamvr: db.settings.steamvr });
});

// ---------- lists ----------
app.get('/api/lists', (req, res) => {
  const db = store.get();
  res.json(db.lists);
});

app.post('/api/lists', (req, res) => {
  const name = (req.body?.name || '').trim();
  if (!name) return res.status(400).json({ error: '列表名称不能为空' });
  const db = store.get();
  const list = { id: store.genId('l'), name, createdAt: new Date().toISOString(), groups: [] };
  db.lists.push(list);
  store.save();
  res.status(201).json(list);
});

app.patch('/api/lists/:id', (req, res) => {
  const db = store.get();
  const list = db.lists.find((l) => l.id === req.params.id);
  if (!list) return res.status(404).json({ error: '列表不存在' });
  const name = (req.body?.name ?? '').trim();
  if (!name) return res.status(400).json({ error: '列表名称不能为空' });
  list.name = name;
  store.save();
  res.json(list);
});

app.delete('/api/lists/:id', (req, res) => {
  const db = store.get();
  const idx = db.lists.findIndex((l) => l.id === req.params.id);
  if (idx < 0) return res.status(404).json({ error: '列表不存在' });
  if (db.lists.length <= 1) return res.status(400).json({ error: '至少保留一个列表' });
  const [removed] = db.lists.splice(idx, 1);
  db.worlds = db.worlds.filter((w) => w.listId !== removed.id);
  store.save();
  res.json({ ok: true });
});

// ---------- worlds ----------
app.get('/api/worlds', (req, res) => {
  const db = store.get();
  let worlds = db.worlds;
  if (req.query.listId) worlds = worlds.filter((w) => w.listId === req.query.listId);
  res.json(worlds);
});

// 从 VRChat 链接预览情报（不落库，供「添加」弹窗自动填充）
app.post('/api/fetch-preview', async (req, res) => {
  const input = (req.body?.url || '').trim();
  if (!input) return res.status(400).json({ error: '请填写世界链接' });
  if (!parseWorldId(input)) {
    return res.status(400).json({ error: '链接格式不对，形如 https://vrchat.com/world/wrld_xxx' });
  }
  try {
    const info = await fetchWorldInfo(input);
    res.json(info);
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

app.post('/api/worlds', async (req, res) => {
  const db = store.get();
  const { listId, groupId, url, name, description, imageUrl, authorName, capacity, releaseStatus, note, tags } = req.body || {};

  const list = db.lists.find((l) => l.id === listId);
  if (!list) return res.status(400).json({ error: '请选择有效列表' });
  if (!url || !parseWorldId(url)) {
    return res.status(400).json({ error: '世界链接无效，形如 https://vrchat.com/world/wrld_xxx' });
  }

  const worldId = parseWorldId(url);
  // 唯一性判定限定在「同一列表 + 同一分组」内：同一个世界允许因不同用途被收进不同分组
  const targetGroupId = (groupId && list.groups?.find((g) => g.id === groupId)) ? groupId : null;
  const dup = db.worlds.find(
    (w) => w.worldId === worldId && w.listId === listId && (w.groupId || null) === targetGroupId
  );
  if (dup) {
    const grpName = targetGroupId ? (list.groups.find((g) => g.id === targetGroupId)?.name || '该分组') : '未分组';
    return res.status(409).json({ error: `该世界已在「${list.name} › ${grpName}」中` });
  }

  // 名称 + 情报字段都为空时才走抓取（搜索收藏/手填场景不需要再抓）
  let info = null;
  const manualName = (name || '').trim();
  const hasInfo = !!(description || '').toString().trim() || !!(imageUrl || '').toString().trim() || !!authorName;
  if (!manualName && !hasInfo) {
    try {
      info = await fetchWorldInfo(url);
    } catch (err) {
      return res.status(502).json({ error: `自动抓取失败：${err.message}；可手填名称后重试` });
    }
  }

  // tags 合并去重：请求带的 tags（搜索透传/手动输入）优先，抓取到的官方 tags 补充在后
  const mergedTags = [
    ...(Array.isArray(tags) ? tags.filter(Boolean) : []),
    ...((info?.tags || []).filter(Boolean))
  ].map((t) => String(t).trim()).filter((t, i, arr) => t && arr.indexOf(t) === i);

  const now = new Date().toISOString();
  const world = {
    id: store.genId('w'),
    listId,
    groupId: (groupId && list.groups?.find((g) => g.id === groupId)) ? groupId : null,
    worldId,
    url: info?.worldUrl || `https://vrchat.com/world/${worldId}`,
    name: manualName || info?.name || worldId,
    description: (description ?? '').toString().trim() || info?.description || '',
    imageUrl: (imageUrl ?? '').toString().trim() || info?.imageUrl || '',
    authorName: (authorName || '').trim() || info?.authorName || '',
    capacity: capacity ?? info?.capacity ?? null,
    releaseStatus: releaseStatus === 'private' || releaseStatus === 'public'
      ? releaseStatus
      : (info?.releaseStatus || 'public'),
    note: (note || '').trim(),
    tags: mergedTags,
    source: info?.source || 'passed-through',
    createdAt: now,
    updatedAt: now
  };
  db.worlds.push(world);
  store.save();
  res.status(201).json(world);
});

// 批量导入：{ listId, text }，text 为多行世界 URL/ID（自动去重行）
app.post('/api/worlds/import-bulk', async (req, res) => {
  const db = store.get();
  const { listId, text, groupId } = req.body || {};
  const list = db.lists.find((l) => l.id === listId);
  if (!list) {
    return res.status(400).json({ error: '请选择有效列表' });
  }
  // 校验分组归属（可选）
  const group = groupId ? (list.groups || []).find((g) => g.id === groupId) : null;
  if (groupId && !group) {
    return res.status(400).json({ error: '目标子分组不存在' });
  }
  if (!text || !text.trim()) {
    return res.status(400).json({ error: '请粘贴至少一行世界链接' });
  }

  // 提取所有 wrld_/world_ ID（容忍混在文字里的链接）
  const ids = [...new Set((String(text).match(/(?:wrld|world)_[\w-]+/g) || []))];
  if (!ids.length) {
    return res.status(400).json({ error: '没有识别到任何世界 ID（形如 wrld_xxx）' });
  }

  const results = { imported: [], duplicates: [], failed: [] };
  const targetGroupId = group ? group.id : null;
  for (const worldId of ids) {
    // 只在同一列表+同一分组内判重；跨分组重复收藏是允许的
    const dup = db.worlds.find(
      (w) => w.worldId === worldId && w.listId === listId && (w.groupId || null) === targetGroupId
    );
    if (dup) {
      const grpName = group ? group.name : '未分组';
      results.duplicates.push({ worldId, name: dup.name, reason: `已在「${list.name} › ${grpName}」中` });
      continue;
    }
    try {
      const info = await fetchWorldInfo(worldId);
      const now = new Date().toISOString();
      const world = {
        id: store.genId('w'),
        listId,
        groupId: group ? group.id : null,
        worldId,
        url: info.worldUrl,
        name: info.name || worldId,
        description: info.description || '',
        imageUrl: info.imageUrl || '',
        authorName: info.authorName || '',
        capacity: info.capacity ?? null,
        releaseStatus: info.releaseStatus || 'public',
        note: '',
        tags: (info.tags || []).filter(Boolean),
        source: info.source || 'imported',
        createdAt: now,
        updatedAt: now
      };
      db.worlds.push(world);
      results.imported.push({ worldId, name: world.name, imageUrl: world.imageUrl, releaseStatus: world.releaseStatus });
    } catch (err) {
      results.failed.push({ worldId, error: err.message });
    }
  }
  store.save();
  res.json({ total: ids.length, ...results });
});

// 「在 VRChat 中打开」：给出可直接投递给客户端的 launch URL。
//
// 关键（实测结论，2026-12-07）：vrchat://launch 的 id 必须是
// `<worldId>:<instanceId>`。只传 worldId 时 VRChat 内部会抛
// IndexOutOfRangeException，游戏界面毫无反应——这正是「跟 VRChat 进程没有联动」的真因。
// 所以这里统一由后端算出可用实例（优先真实在线实例，否则合成一个合法的公共实例号）。
app.post('/api/vrchat/launch-url', async (req, res) => {
  const body = req.body || {};
  // 两种入参都支持：库里条目的 id（w_xxx）或直接的 worldId（wrld_xxx）
  const worldId = parseWorldId(body.worldId || '')
    || parseWorldId(store.get().worlds.find((w) => w.id === body.id)?.worldId || '');
  if (!worldId) return res.status(400).json({ error: '世界 ID 无效' });

  try {
    const r = await vrchat.resolveLaunchLocation(worldId);
    // 注意：location 里的冒号必须保持原样。用 encodeURIComponent 会把 `:` 编成 `%3A`，
    // VRChat 收到 wrld_xxx%3A12345 后切不出 instance，表现和「只传 worldId」一样（界面不动）。
    // 这里只对确实需要转义的字符做编码，冒号和 ~ ( ) 都保留。
    const safeLocation = r.location.replace(/[&?#+%\s]/g, encodeURIComponent);
    res.json({
      worldId,
      location: r.location,
      instanceId: r.instanceId,
      source: r.source, // live=真实在线实例 / synthetic=合成的公共实例
      launchUrl: `vrchat://launch?ref=listofworld&id=${safeLocation}&attach=1`
    });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

app.get('/api/vrchat/favorites', async (req, res) => {
  try {
    res.json(await vrchat.listFavorites());
  } catch (err) {
    res.status(err.message.includes('过期') || err.message.includes('未登录') ? 401 : 502).json({ error: err.message });
  }
});

// 一键导入官方收藏夹：按官方收藏夹分组映射为「子分组」，逐个抓取情报入库（重复跳过），串行限速
app.post('/api/worlds/import-favorites', async (req, res) => {
  const db = store.get();
  const { listId } = req.body || {};
  const list = db.lists.find((l) => l.id === listId);
  if (!list) return res.status(400).json({ error: '请选择有效列表' });

  let fav;
  try {
    fav = await vrchat.listFavorites();
  } catch (err) {
    return res.status(err.message.includes('过期') || err.message.includes('未登录') ? 401 : 502).json({ error: err.message });
  }

  // 在目标列表下建立/复用与官方收藏夹同名的子分组
  const groupMap = {}; // groupKey -> groupId
  for (const g of fav.groups) {
    const existing = list.groups.find((x) => x.name === g.name);
    if (existing) {
      groupMap[g.key] = existing.id;
    } else {
      const ng = { id: store.genId('g'), name: g.name, createdAt: new Date().toISOString() };
      list.groups.push(ng);
      groupMap[g.key] = ng.id;
    }
  }
  store.save();

  const results = { total: fav.total, groups: fav.groups.map((g) => ({ name: g.name, count: g.count })), imported: [], duplicates: [], failed: [] };
  // 官方接口返回顺序 = 官网页面顺序（第一个是最近收藏的）。官方条目没有时间戳，
  // 用导入基准时间逐条倒拨 1 秒，使「最新添加」排序还原官方页面顺序。
  const baseTime = Date.now();
  let seq = 0;
  for (const g of fav.groups) {
    for (const worldId of g.worldIds) {
      // 同一列表+同一分组内判重；同一世界可同时存在于多个分组
      const gid = groupMap[g.key] || null;
      const dup = db.worlds.find(
        (w) => w.worldId === worldId && w.listId === listId && (w.groupId || null) === gid
      );
      if (dup) {
        results.duplicates.push({ worldId, name: dup.name, reason: `已在「${list.name} › ${g.name}」中` });
        continue;
      }
      try {
        const info = await fetchWorldInfo(worldId);
        const t = new Date(baseTime - seq * 1000).toISOString(); // 官方序越靠前 → createdAt 越大
        seq += 1;
        const world = {
          id: store.genId('w'),
          listId,
          groupId: gid,
          worldId,
          url: info.worldUrl,
          name: info.name || worldId,
          description: info.description || '',
          imageUrl: info.imageUrl || '',
          authorName: info.authorName || '',
          capacity: info.capacity ?? null,
          releaseStatus: info.releaseStatus || 'public',
          note: '',
          tags: (info.tags || []).filter(Boolean),
          source: 'favorites-import',
          createdAt: t,
          updatedAt: t
        };
        db.worlds.push(world);
        results.imported.push({ worldId, name: world.name, releaseStatus: world.releaseStatus, group: g.name });
        await new Promise((r) => setTimeout(r, 120)); // 简单限速
      } catch (err) {
        results.failed.push({ worldId, error: err.message });
      }
    }
  }
  store.save();
  res.json(results);
});

// 创建子分组
app.post('/api/lists/:id/groups', (req, res) => {
  const db = store.get();
  const list = db.lists.find((l) => l.id === req.params.id);
  if (!list) return res.status(404).json({ error: '列表不存在' });
  const name = (req.body?.name || '').trim();
  if (!name) return res.status(400).json({ error: '分组名称不能为空' });
  if (!Array.isArray(list.groups)) list.groups = [];
  if (list.groups.find((g) => g.name === name)) return res.status(409).json({ error: '同名分组已存在' });
  const group = { id: store.genId('g'), name, createdAt: new Date().toISOString() };
  list.groups.push(group);
  store.save();
  res.status(201).json(group);
});

app.patch('/api/lists/:id/groups/:gid', (req, res) => {
  const db = store.get();
  const list = db.lists.find((l) => l.id === req.params.id);
  if (!list) return res.status(404).json({ error: '列表不存在' });
  const group = (list.groups || []).find((g) => g.id === req.params.gid);
  if (!group) return res.status(404).json({ error: '分组不存在' });
  const name = (req.body?.name || '').trim();
  if (!name) return res.status(400).json({ error: '分组名称不能为空' });
  group.name = name;
  store.save();
  res.json(group);
});

app.delete('/api/lists/:id/groups/:gid', (req, res) => {
  const db = store.get();
  const list = db.lists.find((l) => l.id === req.params.id);
  if (!list) return res.status(404).json({ error: '列表不存在' });
  const before = (list.groups || []).length;
  list.groups = (list.groups || []).filter((g) => g.id !== req.params.gid);
  if (list.groups.length === before) return res.status(404).json({ error: '分组不存在' });
  // 组内世界回落到无分组（不删除世界本体）
  db.worlds.forEach((w) => { if (w.groupId === req.params.gid) w.groupId = null; });
  store.save();
  res.json({ ok: true });
});

app.patch('/api/worlds/:id', (req, res) => {
  const db = store.get();
  const world = db.worlds.find((w) => w.id === req.params.id);
  if (!world) return res.status(404).json({ error: '世界不存在' });

  const b = req.body || {};
  if (b.listId !== undefined) {
    if (!db.lists.find((l) => l.id === b.listId)) return res.status(400).json({ error: '目标列表不存在' });
    // 跨列表移动：旧分组不属于新列表，必须清空，避免 groupId 悬空（否则世界在新列表里永远看不见）
    if (b.listId !== world.listId) world.groupId = null;
    world.listId = b.listId;
  }
  if (b.groupId !== undefined) {
    // groupId 为 null 表示移出分组；非空需属于该世界所在列表的分组
    if (b.groupId !== null) {
      const list = db.lists.find((l) => l.id === world.listId);
      if (!list || !(list.groups || []).find((g) => g.id === b.groupId)) {
        return res.status(400).json({ error: '目标分组不存在' });
      }
    }
    world.groupId = b.groupId;
  }
  if (b.name !== undefined) world.name = String(b.name).trim() || world.name;
  if (b.description !== undefined) world.description = String(b.description);
  if (b.imageUrl !== undefined) world.imageUrl = String(b.imageUrl).trim();
  if (b.note !== undefined) world.note = String(b.note).trim();
  if (b.tags !== undefined && Array.isArray(b.tags)) world.tags = b.tags.filter(Boolean);
  world.updatedAt = new Date().toISOString();
  store.save();
  res.json(world);
});

// 重新抓取情报
app.post('/api/worlds/:id/refresh', async (req, res) => {
  const db = store.get();
  const world = db.worlds.find((w) => w.id === req.params.id);
  if (!world) return res.status(404).json({ error: '世界不存在' });
  try {
    const info = await fetchWorldInfo(world.worldId);
    world.name = info.name || world.name;
    world.description = info.description || world.description;
    world.imageUrl = info.imageUrl || world.imageUrl;
    world.authorName = info.authorName || world.authorName;
    world.capacity = info.capacity ?? world.capacity;
    world.releaseStatus = info.releaseStatus || world.releaseStatus || 'public';
    // 官方 tags 合并进现有 tags（去重）
    const merged = [...(world.tags || []), ...(info.tags || [])]
      .map((t) => String(t).trim()).filter((t, i, arr) => t && arr.indexOf(t) === i);
    world.tags = merged;
    world.source = info.source;
    world.updatedAt = new Date().toISOString();
    store.save();
    res.json(world);
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

app.delete('/api/worlds/:id', (req, res) => {
  const db = store.get();
  const idx = db.worlds.findIndex((w) => w.id === req.params.id);
  if (idx < 0) return res.status(404).json({ error: '世界不存在' });
  db.worlds.splice(idx, 1);
  store.save();
  res.json({ ok: true });
});

// ---------- VRChat 账号登录 / 搜索代理 ----------
app.get('/api/vrchat/status', async (req, res) => {
  try { res.json(await vrchat.status()); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/vrchat/login', async (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) return res.status(400).json({ error: '请填写账号与密码' });
  try {
    res.json(await vrchat.login(username, password));
  } catch (err) {
    res.status(401).json({ error: err.message });
  }
});

app.post('/api/vrchat/2fa', async (req, res) => {
  const { code } = req.body || {};
  if (!code) return res.status(400).json({ error: '请填写验证码' });
  try {
    res.json(await vrchat.verify2fa(code));
  } catch (err) {
    res.status(401).json({ error: err.message });
  }
});

app.post('/api/vrchat/logout', async (req, res) => {
  try {
    await vrchat.logout();
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/vrchat/search', async (req, res) => {
  const { search, sort, order, n, offset, releaseStatus } = req.query;
  try {
    res.json(await vrchat.searchWorlds({ search, sort, order, n, offset, releaseStatus }));
  } catch (err) {
    res.status(err.message.includes('过期') || err.message.includes('未登录') ? 401 : 502).json({ error: err.message });
  }
});

// ---------- 操作日志接口 ----------
// 前端「每一步点击」批量上报到这里，与后端 requestLogger 的 API 日志按时间轴合并
app.post('/api/logs/client', (req, res) => {
  const { events } = req.body || {};
  if (!Array.isArray(events) || events.length === 0) return res.json({ ok: true, written: 0 });
  // 限制单次上报量与单条大小，防止被滥用
  const capped = events.slice(0, 200);
  let written = 0;
  for (const ev of capped) {
    if (!ev || typeof ev !== 'object') continue;
    logInfo('ui.' + String(ev.type || 'event').slice(0, 40), {
      detail: String(ev.detail || '').slice(0, 500),
      selector: ev.selector ? String(ev.selector).slice(0, 200) : undefined,
      text: ev.text ? String(ev.text).slice(0, 120) : undefined,
      route: ev.route ? String(ev.route).slice(0, 120) : undefined,
      clientTs: ev.t || undefined
    });
    written += 1;
  }
  res.json({ ok: true, written });
});

// 查询日志位置与文件列表（UI 用）
app.get('/api/logs/info', (req, res) => {
  res.json(getLogInfo());
});

// 打开日志所在文件夹（由 Electron 主进程处理，浏览器环境返回不可用）
app.post('/api/logs/reveal', (req, res) => {
  const info = getLogInfo();
  // 通过 Electron 的 shell 打开；纯浏览器模式下返回路径让前端提示
  res.json({ ok: true, dir: info.dir, file: info.file, canReveal: false });
});

// 导出最近一个日志文件的文本内容（方便用户直接复制粘贴给助手）
app.get('/api/logs/recent', (req, res) => {
  const { limit = 500 } = req.query;
  const info = getLogInfo();
  if (!info.file || !fs.existsSync(info.file)) {
    return res.status(404).json({ error: '暂无日志文件' });
  }
  try {
    const lines = fs.readFileSync(info.file, 'utf8').trim().split('\n');
    const take = Math.min(Math.max(Number(limit) || 500, 1), 5000);
    res.json({
      file: info.file,
      dir: info.dir,
      totalLines: lines.length,
      lines: lines.slice(-take)
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.use('/api', (req, res) => res.status(404).json({ error: '接口不存在' }));

// ---------- 静态托管前端构建产物（支持 Electron 打包时外部传入目录） ----------
const distDir = process.env.WEB_DIST_DIR || path.join(__dirname, '..', 'web', 'dist');
app.use(express.static(distDir));
app.get(/^\/(?!api\/).*/, (req, res) => res.sendFile(path.join(distDir, 'index.html')));

// 导出 start({ port })：port=0 时随机端口，供 Electron 主进程拿真实端口；
// 直接 node server/index.js 时保持原行为（固定 5182，console 提示）
let serverInstance = null;
export function start({ port = Number(process.env.PORT || 5182) } = {}) {
  serverInstance = app.listen(port, () => {
    const actual = serverInstance.address().port;
    console.log(`[server] VRChat 世界收藏站已启动: http://localhost:${actual}`);
  });
  return {
    get port() {
      return serverInstance.address().port;
    },
    close: () => new Promise((resolve) => serverInstance.close(resolve))
  };
}

// 直接运行时自动启动（被 Electron import 时不自动监听）
const isDirectRun = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isDirectRun) {
  start();
}
