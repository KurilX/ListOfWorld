// 极简 JSON 文件存储：data/db.json，原子写入（tmp + rename）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

// 捕获设置默认值：浏览器/剪贴板捕获默认开启（用户要求「打开之后…默认打开」）
export const DEFAULT_CAPTURE_SETTINGS = {
  enabled: true,      // 总开关：是否监听剪贴板与浏览器地址
  clipboard: true,    // 剪贴板里出现世界链接时弹窗询问
  browser: true,      // 浏览器里打开 VRChat 世界页时弹窗询问
  autoImport: false,  // 捕获后直接导入、不再询问
  followView: true,   // 导入落点跟随「当前正在查看的列表 / 子分组」
  listId: '',         // followView=false 时使用的固定列表
  groupId: null       // followView=false 时使用的固定子分组
};

// SteamVR 联动设置默认值：当由 SteamVR 拉起（--close-with-steamvr）时，退出 SteamVR 自动关闭本程序
export const DEFAULT_STEAMVR_SETTINGS = {
  closeWithSteamVR: true
};

const DEFAULT_DB = {
  lists: [
    { id: 'l_default', name: '默认收藏', createdAt: new Date().toISOString(), groups: [] }
  ],
  worlds: [],
  settings: {
    vrchat: null,
    capture: { ...DEFAULT_CAPTURE_SETTINGS },
    steamvr: { ...DEFAULT_STEAMVR_SETTINGS }
  }
};

let db = null;

function ensureDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

export function load() {
  ensureDir();
  if (fs.existsSync(DB_FILE)) {
    try {
      db = JSON.parse(fs.readFileSync(DB_FILE, 'utf-8'));
      // 兜底：缺失的键补默认值
      if (!Array.isArray(db.lists)) db.lists = JSON.parse(JSON.stringify(DEFAULT_DB.lists));
      if (!Array.isArray(db.worlds)) db.worlds = [];
      if (!db.settings || typeof db.settings !== 'object') db.settings = { vrchat: null };
      // 老库补齐 capture 设置（含以后新增的字段），保证前端永远拿到完整对象
      if (!db.settings.capture || typeof db.settings.capture !== 'object') {
        db.settings.capture = {};
      }
      for (const [k, v] of Object.entries(DEFAULT_CAPTURE_SETTINGS)) {
        if (db.settings.capture[k] === undefined) db.settings.capture[k] = v;
      }
      if (!db.settings.steamvr || typeof db.settings.steamvr !== 'object') {
        db.settings.steamvr = {};
      }
      for (const [k, v] of Object.entries(DEFAULT_STEAMVR_SETTINGS)) {
        if (db.settings.steamvr[k] === undefined) db.settings.steamvr[k] = v;
      }
      // 列表补 groups（一级子分组）字段；world 补 groupId
      db.lists.forEach((l) => { if (!Array.isArray(l.groups)) l.groups = []; });
      db.worlds.forEach((w) => { if (w.groupId === undefined) w.groupId = null; });

      // 数据自愈：清洗指向已不存在列表/分组的世界记录，避免「侧栏有计数但列表渲染异常」
      const listIds = new Set(db.lists.map((l) => l.id));
      const validPairs = new Set(); // `${listId}::${groupId ?? ''}`
      for (const l of db.lists) {
        validPairs.add(`${l.id}::`);
        for (const g of l.groups) validPairs.add(`${l.id}::${g.id}`);
      }
      const before = db.worlds.length;
      let healed = 0;
      db.worlds = db.worlds.filter((w) => {
        if (!listIds.has(w.listId)) { healed += 1; return false; }
        const key = `${w.listId}::${w.groupId || ''}`;
        if (w.groupId && !validPairs.has(key)) {
          w.groupId = null; // 分组已被删除 → 回落到未分组，但保留世界
          healed += 1;
        }
        return true;
      });
      if (healed > 0) {
        console.warn(`[store] 数据自愈：清理/修正了 ${healed} 条记录（${before} → ${db.worlds.length}）`);
        save();
      }
    } catch (err) {
      console.error('[store] db.json 解析失败，使用默认数据:', err.message);
      db = JSON.parse(JSON.stringify(DEFAULT_DB));
    }
  } else {
    db = JSON.parse(JSON.stringify(DEFAULT_DB));
    save();
  }
  return db;
}

export function get() {
  if (!db) load();
  return db;
}

export function save() {
  ensureDir();
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf-8');
  fs.renameSync(tmp, DB_FILE);
}

export function genId(prefix) {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}
