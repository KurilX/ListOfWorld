use chrono::Utc;
use rand::Rng;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureSettings {
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default = "default_true")]
    pub clipboard: bool,
    #[serde(default = "default_true")]
    pub browser: bool,
    #[serde(default)]
    pub auto_import: bool,
    #[serde(default = "default_true")]
    pub follow_view: bool,
    #[serde(default)]
    pub list_id: String,
    #[serde(default)]
    pub group_id: Option<String>,
}

fn default_true() -> bool {
    true
}

impl Default for CaptureSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            clipboard: true,
            browser: true,
            auto_import: false,
            follow_view: true,
            list_id: String::new(),
            group_id: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SteamVrSettings {
    #[serde(default = "default_true")]
    pub close_with_steam_vr: bool,
}

impl Default for SteamVrSettings {
    fn default() -> Self {
        Self {
            close_with_steam_vr: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VrchatCreds {
    pub username: String,
    pub auth_cookie: Option<String>,
    #[serde(default)]
    pub two_factor_auth: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub factors: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub saved_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    #[serde(default)]
    pub vrchat: Option<VrchatCreds>,
    #[serde(default)]
    pub capture: CaptureSettings,
    #[serde(default)]
    pub steamvr: SteamVrSettings,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Group {
    pub id: String,
    pub name: String,
    #[serde(default = "now_iso")]
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorldList {
    pub id: String,
    pub name: String,
    #[serde(default = "now_iso")]
    pub created_at: String,
    #[serde(default)]
    pub groups: Vec<Group>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorldEntry {
    pub id: String,
    pub list_id: String,
    #[serde(default)]
    pub group_id: Option<String>,
    pub world_id: String,
    pub url: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub image_url: String,
    #[serde(default)]
    pub author_name: String,
    #[serde(default)]
    pub capacity: Option<i64>,
    #[serde(default = "default_public")]
    pub release_status: String,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default = "default_source")]
    pub source: String,
    #[serde(default = "now_iso")]
    pub created_at: String,
    #[serde(default = "now_iso")]
    pub updated_at: String,
}

fn default_public() -> String {
    "public".to_string()
}

fn default_source() -> String {
    "passed-through".to_string()
}

pub fn now_iso() -> String {
    Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Database {
    pub lists: Vec<WorldList>,
    pub worlds: Vec<WorldEntry>,
    pub settings: Settings,
}

impl Default for Database {
    fn default() -> Self {
        Self {
            lists: vec![WorldList {
                id: "l_default".to_string(),
                name: "默认收藏".to_string(),
                created_at: now_iso(),
                groups: Vec::new(),
            }],
            worlds: Vec::new(),
            settings: Settings::default(),
        }
    }
}

pub struct Store {
    data_dir: PathBuf,
    db_file: PathBuf,
    pub db: Mutex<Database>,
}

impl Store {
    pub fn open(data_dir: PathBuf) -> Self {
        let _ = fs::create_dir_all(&data_dir);
        let db_file = data_dir.join("db.json");
        let db = load_db(&db_file);
        Self {
            data_dir,
            db_file,
            db: Mutex::new(db),
        }
    }

    pub fn data_dir(&self) -> &Path {
        &self.data_dir
    }

    pub fn save_locked(&self, db: &Database) -> Result<(), String> {
        let _ = fs::create_dir_all(&self.data_dir);
        let tmp = self.db_file.with_extension("json.tmp");
        // Compact JSON to avoid large temporary string spikes
        let json = serde_json::to_string(db).map_err(|e| format!("序列化失败: {e}"))?;
        fs::write(&tmp, json).map_err(|e| format!("写入临时文件失败: {e}"))?;
        fs::rename(&tmp, &self.db_file).map_err(|e| format!("替换 db.json 失败: {e}"))?;
        Ok(())
    }

    pub fn read<R>(&self, f: impl FnOnce(&Database) -> R) -> R {
        let guard = self.db.lock().unwrap_or_else(|e| e.into_inner());
        f(&guard)
    }

    pub fn write<R>(&self, f: impl FnOnce(&mut Database) -> R) -> R {
        let mut guard = self.db.lock().unwrap_or_else(|e| e.into_inner());
        let res = f(&mut guard);
        let _ = self.save_locked(&guard);
        res
    }

    pub fn write_conditional<R>(&self, f: impl FnOnce(&mut Database) -> (bool, R)) -> R {
        let mut guard = self.db.lock().unwrap_or_else(|e| e.into_inner());
        let (dirty, res) = f(&mut guard);
        if dirty {
            let _ = self.save_locked(&guard);
        }
        res
    }
}

fn load_db(db_file: &Path) -> Database {
    if !db_file.exists() {
        let db = Database::default();
        if let Some(parent) = db_file.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if let Ok(text) = serde_json::to_string(&db) {
            let _ = fs::write(db_file, text);
        }
        return db;
    }

    let raw = match fs::read_to_string(db_file) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("[store] 读取 db.json 失败: {e}");
            return Database::default();
        }
    };

    let mut db: Database = match serde_json::from_str(&raw) {
        Ok(d) => d,
        Err(e) => {
            eprintln!("[store] db.json 解析失败，使用默认数据: {e}");
            return Database::default();
        }
    };

    if db.lists.is_empty() {
        db.lists = Database::default().lists;
    }

    // 数据自愈：清理指向不存在列表/分组的记录
    let list_ids: HashSet<String> = db.lists.iter().map(|l| l.id.clone()).collect();
    let mut valid_pairs: HashSet<String> = HashSet::new();
    for l in &db.lists {
        valid_pairs.insert(format!("{}::", l.id));
        for g in &l.groups {
            valid_pairs.insert(format!("{}::{}", l.id, g.id));
        }
    }
    let before = db.worlds.len();
    let mut healed = 0usize;
    db.worlds.retain_mut(|w| {
        if !list_ids.contains(&w.list_id) {
            healed += 1;
            return false;
        }
        if let Some(ref gid) = w.group_id {
            if !gid.is_empty() {
                let key = format!("{}::{}", w.list_id, gid);
                if !valid_pairs.contains(&key) {
                    w.group_id = None;
                    healed += 1;
                }
            } else {
                w.group_id = None;
            }
        }
        true
    });
    if healed > 0 {
        eprintln!(
            "[store] 数据自愈：清理/修正了 {healed} 条记录（{before} → {}）",
            db.worlds.len()
        );
        if let Ok(text) = serde_json::to_string(&db) {
            let tmp = db_file.with_extension("json.tmp");
            if fs::write(&tmp, text).is_ok() {
                let _ = fs::rename(&tmp, db_file);
            }
        }
    }

    db
}

pub fn gen_id(prefix: &str) -> String {
    let ts = Utc::now().timestamp_millis() as u64;
    let rand_part: u32 = rand::thread_rng().gen();
    format!("{prefix}_{}{}", to_base36(ts), &to_base36(rand_part as u64)[..6.min(to_base36(rand_part as u64).len())])
}

fn to_base36(mut n: u64) -> String {
    const DIGITS: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    if n == 0 {
        return "0".to_string();
    }
    let mut buf = Vec::new();
    while n > 0 {
        buf.push(DIGITS[(n % 36) as usize]);
        n /= 36;
    }
    buf.reverse();
    String::from_utf8(buf).unwrap_or_else(|_| "0".to_string())
}

pub fn settings_public_json(db: &Database, data_dir: &Path) -> Value {
    json!({
        "capture": db.settings.capture,
        "steamvr": { "closeWithSteamVR": db.settings.steamvr.close_with_steam_vr },
        "dataDir": data_dir.to_string_lossy().to_string()
    })
}
