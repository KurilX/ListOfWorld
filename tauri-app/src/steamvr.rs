use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

const APP_KEY: &str = "com.kurilx.listofworld";
const LEGACY_APP_KEYS: &[&str] = &["com.custom.listofworld"];
const CLOSE_ARG: &str = "--close-with-steamvr";
const MANIFEST_FILENAME: &str = "ListOfWorld.vrmanifest";

pub fn has_close_with_steamvr_arg(args: &[String]) -> bool {
    args.iter()
        .any(|a| a.trim().eq_ignore_ascii_case(CLOSE_ARG))
}

#[cfg(windows)]
pub fn is_steamvr_running() -> bool {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };

    unsafe {
        let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else {
            return false;
        };
        let mut entry = PROCESSENTRY32W::default();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut found = false;
        if Process32FirstW(snap, &mut entry).is_ok() {
            loop {
                let len = entry
                    .szExeFile
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(entry.szExeFile.len());
                let name = String::from_utf16_lossy(&entry.szExeFile[..len]);
                if name.eq_ignore_ascii_case("vrserver.exe") {
                    found = true;
                    break;
                }
                if Process32NextW(snap, &mut entry).is_err() {
                    break;
                }
            }
        }
        let _ = CloseHandle(snap);
        found
    }
}

#[cfg(not(windows))]
pub fn is_steamvr_running() -> bool {
    false
}

fn read_json_safe(path: &Path) -> Option<Value> {
    let raw = fs::read_to_string(path).ok()?;
    let trimmed = raw.trim_start_matches('\u{feff}');
    serde_json::from_str(trimmed).ok()
}

fn write_json_atomic(path: &Path, data: &Value) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
    }
    let tmp = path.with_extension(format!("tmp.{}", std::process::id()));
    let content = serde_json::to_string_pretty(data).map_err(|e| e.to_string())? + "\n";
    fs::write(&tmp, content).map_err(|e| format!("写入失败: {e}"))?;
    fs::rename(&tmp, path).map_err(|e| format!("替换文件失败: {e}"))?;
    Ok(())
}

fn resolve_steamvr_config_dir() -> Option<PathBuf> {
    let local_app_data = std::env::var("LOCALAPPDATA").ok()?;
    let vrpath = Path::new(&local_app_data)
        .join("openvr")
        .join("openvrpaths.vrpath");
    let parsed = read_json_safe(&vrpath)?;
    let cfg = parsed.get("config")?.as_array()?.first()?.as_str()?;
    let p = PathBuf::from(cfg);
    if p.exists() {
        Some(p)
    } else {
        None
    }
}

fn build_manifest_object(exe_name: &str) -> Value {
    json!({
        "source": "builtin",
        "applications": [
            {
                "app_key": APP_KEY,
                "launch_type": "binary",
                "binary_path_windows": exe_name,
                "arguments": CLOSE_ARG,
                "is_dashboard_overlay": true,
                "strings": {
                    "en_us": {
                        "name": "ListOfWorld",
                        "description": "VRChat world collection & launcher"
                    },
                    "zh_cn": {
                        "name": "世界藏书馆 (ListOfWorld)",
                        "description": "VRChat 世界收藏与快速进入工具"
                    }
                }
            }
        ]
    })
}

pub fn get_steamvr_status() -> Value {
    let Some(config_dir) = resolve_steamvr_config_dir() else {
        return json!({
            "ok": true,
            "installed": false,
            "configDir": Value::Null,
            "autoLaunch": false,
            "manifestPath": Value::Null,
            "isPackaged": true
        });
    };

    let app_config = read_json_safe(&config_dir.join("appconfig.json"));
    let manifest_path = app_config
        .as_ref()
        .and_then(|c| c.get("manifest_paths"))
        .and_then(|v| v.as_array())
        .and_then(|arr| {
            arr.iter().find_map(|p| {
                let s = p.as_str()?;
                let base = Path::new(s).file_name()?.to_string_lossy();
                if base.eq_ignore_ascii_case(MANIFEST_FILENAME) {
                    Some(s.to_string())
                } else {
                    None
                }
            })
        });

    let mut auto_launch = false;
    let vrapp_dir = config_dir.join("vrappconfig");
    let mut files = vec![vrapp_dir.join(format!("{APP_KEY}.vrappconfig"))];
    for legacy in LEGACY_APP_KEYS {
        files.push(vrapp_dir.join(format!("{legacy}.vrappconfig")));
    }
    for f in files {
        if let Some(cfg) = read_json_safe(&f) {
            if let Some(v) = cfg.get("autolaunch").and_then(|x| x.as_bool()) {
                auto_launch = v;
                break;
            }
        }
    }

    json!({
        "ok": true,
        "installed": true,
        "configDir": config_dir.to_string_lossy(),
        "autoLaunch": manifest_path.is_some() && auto_launch,
        "manifestPath": manifest_path,
        "isPackaged": true
    })
}

pub fn set_steamvr_autolaunch(enabled: bool, exe_path: &Path) -> Value {
    let Some(config_dir) = resolve_steamvr_config_dir() else {
        return json!({
            "ok": false,
            "error": "未检测到 SteamVR 配置目录（请先安装并至少运行一次 SteamVR）"
        });
    };

    let vrapp_dir = config_dir.join("vrappconfig");
    let vrapp_file = vrapp_dir.join(format!("{APP_KEY}.vrappconfig"));
    let app_config_file = config_dir.join("appconfig.json");
    let mut app_config = read_json_safe(&app_config_file)
        .unwrap_or_else(|| json!({ "manifest_paths": [] }));

    for legacy in LEGACY_APP_KEYS {
        let lf = vrapp_dir.join(format!("{legacy}.vrappconfig"));
        if lf.exists() {
            let _ = fs::remove_file(lf);
        }
    }

    if enabled {
        let exe_dir = exe_path.parent().unwrap_or_else(|| Path::new("."));
        let exe_name = exe_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("listofworld.exe");
        let manifest_path = exe_dir.join(MANIFEST_FILENAME);
        if let Err(e) = write_json_atomic(&manifest_path, &build_manifest_object(exe_name)) {
            return json!({ "ok": false, "error": e });
        }

        let target_norm = manifest_path.to_string_lossy().to_ascii_lowercase();
        let mut list: Vec<Value> = app_config
            .get("manifest_paths")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .filter(|p| {
                let Some(s) = p.as_str() else { return false };
                let base = Path::new(s)
                    .file_name()
                    .map(|n| n.to_string_lossy().to_ascii_lowercase())
                    .unwrap_or_default();
                base != MANIFEST_FILENAME.to_ascii_lowercase()
                    && s.to_ascii_lowercase() != target_norm
            })
            .collect();
        list.push(Value::String(manifest_path.to_string_lossy().to_string()));
        if let Some(obj) = app_config.as_object_mut() {
            obj.insert("manifest_paths".to_string(), Value::Array(list));
        }
        if let Err(e) = write_json_atomic(&app_config_file, &app_config) {
            return json!({ "ok": false, "error": e });
        }

        let mut prev = read_json_safe(&vrapp_file).unwrap_or_else(|| json!({}));
        if let Some(obj) = prev.as_object_mut() {
            obj.insert("autolaunch".to_string(), Value::Bool(true));
            obj.entry("last_launch_time".to_string())
                .or_insert_with(|| Value::String("0".to_string()));
        }
        if let Err(e) = write_json_atomic(&vrapp_file, &prev) {
            return json!({ "ok": false, "error": e });
        }

        return json!({
            "ok": true,
            "autoLaunch": true,
            "manifestPath": manifest_path.to_string_lossy(),
            "configDir": config_dir.to_string_lossy()
        });
    }

    let mut prev = read_json_safe(&vrapp_file).unwrap_or_else(|| json!({}));
    if let Some(obj) = prev.as_object_mut() {
        obj.insert("autolaunch".to_string(), Value::Bool(false));
        obj.entry("last_launch_time".to_string())
            .or_insert_with(|| Value::String("0".to_string()));
    }
    if let Err(e) = write_json_atomic(&vrapp_file, &prev) {
        return json!({ "ok": false, "error": e });
    }

    json!({
        "ok": true,
        "autoLaunch": false,
        "configDir": config_dir.to_string_lossy()
    })
}

pub struct SteamVrWatcher {
    stop_flag: Arc<AtomicBool>,
}

impl SteamVrWatcher {
    pub fn start(on_exit: impl FnOnce() + Send + 'static) -> Self {
        let stop_flag = Arc::new(AtomicBool::new(false));
        let flag = Arc::clone(&stop_flag);
        std::thread::spawn(move || {
            let mut saw_running = false;
            let mut miss_count = 0u32;
            std::thread::sleep(Duration::from_millis(1000));
            while !flag.load(Ordering::Relaxed) {
                if is_steamvr_running() {
                    saw_running = true;
                    miss_count = 0;
                } else if saw_running {
                    miss_count += 1;
                    if miss_count >= 2 {
                        on_exit();
                        break;
                    }
                }
                std::thread::sleep(Duration::from_millis(3000));
            }
        });
        Self { stop_flag }
    }

    pub fn stop(&self) {
        self.stop_flag.store(true, Ordering::Relaxed);
    }
}
