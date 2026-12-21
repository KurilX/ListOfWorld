#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod api;
mod capture;
mod logger;
mod scraper;
mod shared_lock;
mod steamvr;
mod store;
mod vrchat;
mod vrchat_launch;

use api::{build_router, AppState};
use capture::{CaptureConfig, CaptureManager};
use logger::Logger;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use shared_lock::{
    acquire as acquire_shared_lock, format_busy_message, show_busy_message, LockOutcome, SharedLock,
};
use steamvr::{has_close_with_steamvr_arg, SteamVrWatcher};
use store::Store;
use tauri::{AppHandle, Emitter, Manager, UserAttentionType, WebviewUrl, WebviewWindowBuilder};

const BRIDGE_SHIM_JS: &str = r#"
(function () {
  if (window.electronAPI) return;
  const invoke = (cmd, args) => {
    if (window.__TAURI_INTERNALS__ && typeof window.__TAURI_INTERNALS__.invoke === 'function') {
      return window.__TAURI_INTERNALS__.invoke(cmd, args || {});
    }
    if (window.__TAURI__ && window.__TAURI__.core && typeof window.__TAURI__.core.invoke === 'function') {
      return window.__TAURI__.core.invoke(cmd, args || {});
    }
    return Promise.reject(new Error('Tauri IPC unavailable'));
  };
  const listen = (eventName, cb) => {
    if (window.__TAURI__ && window.__TAURI__.event && typeof window.__TAURI__.event.listen === 'function') {
      let unlisten = null;
      window.__TAURI__.event.listen(eventName, (ev) => {
        try { cb(ev && ev.payload); } catch (_) {}
      }).then((fn) => { unlisten = fn; }).catch(() => {});
      return () => { if (typeof unlisten === 'function') unlisten(); };
    }
    return () => {};
  };
  window.electronAPI = {
    isElectron: true,
    isTauri: true,
    copyText: (text) => invoke('copy_text', { text: String(text ?? '') }),
    readText: () => invoke('read_text'),
    openExternal: (url) => invoke('open_external', { url: String(url ?? '') }),
    launchVrchat: (url) => invoke('launch_vrchat', { url: String(url ?? '') }),
    openLogDir: () => invoke('open_log_dir'),
    readLogTail: (lines) => invoke('read_log_tail', { lines: Number(lines) || 200 }),
    onCaptureCandidate: (cb) => listen('capture:candidate', cb),
    applyCaptureSettings: (settings) => invoke('apply_capture_settings', { settings: settings || {} }),
    getSteamVrStatus: () => invoke('get_steamvr_status'),
    setSteamVrAutoLaunch: (enabled) => invoke('set_steamvr_autolaunch', { enabled: Boolean(enabled) }),
    applySteamVrSettings: (settings) => invoke('apply_steamvr_settings', { settings: settings || {} })
  };
})();
"#;

struct RuntimeState {
    logger: Arc<Logger>,
    capture: Mutex<Option<CaptureManager>>,
    steamvr_watcher: Mutex<Option<SteamVrWatcher>>,
    launched_by_steamvr: Mutex<bool>,
    close_with_steamvr: Mutex<bool>,
    #[allow(dead_code)]
    shared_lock: SharedLock,
    app_handle: AppHandle,
}

impl RuntimeState {
    fn sync_steamvr_watcher(&self) {
        let launched = *self.launched_by_steamvr.lock().unwrap_or_else(|e| e.into_inner());
        let enabled = *self.close_with_steamvr.lock().unwrap_or_else(|e| e.into_inner());
        let should_watch = launched && enabled;
        let mut guard = self.steamvr_watcher.lock().unwrap_or_else(|e| e.into_inner());
        if should_watch {
            if guard.is_none() {
                let handle = self.app_handle.clone();
                let logger = Arc::clone(&self.logger);
                *guard = Some(SteamVrWatcher::start(move || {
                    logger.info("steamvr.exit", json!({ "action": "quit" }));
                    handle.exit(0);
                }));
            }
        } else if let Some(w) = guard.take() {
            w.stop();
        }
    }
}

#[tauri::command]
fn copy_text(text: String) -> Value {
    match arboard::Clipboard::new().and_then(|mut cb| cb.set_text(text)) {
        Ok(()) => json!({ "ok": true }),
        Err(e) => json!({ "ok": false, "error": e.to_string() }),
    }
}

#[tauri::command]
fn read_text() -> Value {
    match arboard::Clipboard::new().and_then(|mut cb| cb.get_text()) {
        Ok(text) => json!({ "ok": true, "text": text }),
        Err(e) => json!({ "ok": false, "error": e.to_string() }),
    }
}

#[tauri::command]
fn open_external(url: String) -> Value {
    let Ok(parsed) = url::Url::parse(url.trim()) else {
        return json!({ "ok": false, "error": "无效的链接" });
    };
    let scheme = parsed.scheme();
    if scheme != "http" && scheme != "https" && scheme != "vrchat" {
        return json!({ "ok": false, "error": "不支持的链接协议" });
    }
    match open::that(url.trim()) {
        Ok(()) => json!({ "ok": true }),
        Err(e) => json!({ "ok": false, "error": e.to_string() }),
    }
}

#[tauri::command]
async fn launch_vrchat(url: String) -> Value {
    tokio::task::spawn_blocking(move || vrchat_launch::launch_vrchat(&url))
        .await
        .unwrap_or_else(|e| json!({ "ok": false, "error": e.to_string() }))
}

#[tauri::command]
fn open_log_dir(state: tauri::State<'_, Arc<RuntimeState>>) -> Value {
    let dir = state.logger.dir();
    match open::that(&dir) {
        Ok(()) => json!({ "ok": true, "dir": dir.to_string_lossy() }),
        Err(e) => json!({ "ok": false, "error": e.to_string() }),
    }
}

#[tauri::command]
fn read_log_tail(state: tauri::State<'_, Arc<RuntimeState>>, lines: Option<usize>) -> Value {
    let n = lines.unwrap_or(200).clamp(1, 2000);
    match state.logger.read_tail(n) {
        Ok((dir, file, total, data)) => json!({
            "ok": true,
            "file": file.to_string_lossy(),
            "dir": dir.to_string_lossy(),
            "total": total,
            "lines": data
        }),
        Err(e) => json!({ "ok": false, "error": e }),
    }
}

#[tauri::command]
fn apply_capture_settings(state: tauri::State<'_, Arc<RuntimeState>>, settings: Value) -> Value {
    let cfg = CaptureConfig {
        enabled: settings
            .get("enabled")
            .and_then(|v| v.as_bool())
            .unwrap_or(true),
        clipboard: settings
            .get("clipboard")
            .and_then(|v| v.as_bool())
            .unwrap_or(true),
        browser: settings
            .get("browser")
            .and_then(|v| v.as_bool())
            .unwrap_or(true),
        auto_import: settings
            .get("autoImport")
            .and_then(|v| v.as_bool())
            .unwrap_or(false),
    };
    if let Some(mgr) = state
        .capture
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_ref()
    {
        mgr.update(cfg.clone());
    }
    json!({
        "ok": true,
        "settings": {
            "enabled": cfg.enabled,
            "clipboard": cfg.clipboard,
            "browser": cfg.browser,
            "autoImport": cfg.auto_import
        }
    })
}

#[tauri::command]
fn get_steamvr_status() -> Value {
    steamvr::get_steamvr_status()
}

#[tauri::command]
fn set_steamvr_autolaunch(enabled: bool) -> Value {
    match std::env::current_exe() {
        Ok(exe) => steamvr::set_steamvr_autolaunch(enabled, &exe),
        Err(e) => json!({ "ok": false, "error": e.to_string() }),
    }
}

#[tauri::command]
fn apply_steamvr_settings(state: tauri::State<'_, Arc<RuntimeState>>, settings: Value) -> Value {
    let close_with = settings
        .get("closeWithSteamVR")
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
    *state
        .close_with_steamvr
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = close_with;
    state.sync_steamvr_watcher();
    json!({ "ok": true, "settings": { "closeWithSteamVR": close_with } })
}

fn resolve_data_dir(app: &AppHandle) -> PathBuf {
    if cfg!(debug_assertions) {
        let local = PathBuf::from("../data");
        if local.exists() {
            return local;
        }
    }
    // 与 Electron 打包版共用同一份数据：%APPDATA%\vrchat-world-collection\data
    if let Ok(roaming) = std::env::var("APPDATA") {
        let shared = PathBuf::from(&roaming).join("vrchat-world-collection").join("data");
        return shared;
    }
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("data"))
        .join("data")
}

fn resolve_dist_dir(app: &AppHandle) -> PathBuf {
    if let Ok(res_dir) = app.path().resource_dir() {
        let bundled = res_dir.join("web-dist");
        if bundled.join("index.html").exists() {
            return bundled;
        }
    }
    let dev = PathBuf::from("../web/dist");
    if dev.join("index.html").exists() {
        return dev;
    }
    PathBuf::from("web/dist")
}

fn main() {
    let startup_args: Vec<String> = std::env::args().collect();
    let initial_launched_by_steamvr = has_close_with_steamvr_arg(&startup_args);

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            let from_steamvr = has_close_with_steamvr_arg(&args);
            if from_steamvr {
                if let Some(rt) = app.try_state::<Arc<RuntimeState>>() {
                    *rt.launched_by_steamvr
                        .lock()
                        .unwrap_or_else(|e| e.into_inner()) = true;
                    rt.sync_steamvr_watcher();
                }
            }
            if !from_steamvr {
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.unminimize();
                    let _ = win.show();
                    let _ = win.set_focus();
                }
            }
        }))
        .setup(move |app| {
            let handle = app.handle().clone();
            let exe_dir = std::env::current_exe()
                .ok()
                .and_then(|p| p.parent().map(PathBuf::from))
                .unwrap_or_else(|| PathBuf::from("."));
            let data_dir = resolve_data_dir(&handle);
            // 共享数据目录跨进程互斥：后启动的版本（Electron 或 Tauri）提示后退出
            let shared_lock = match acquire_shared_lock(&data_dir) {
                Ok(LockOutcome::Acquired(lock)) => lock,
                Ok(LockOutcome::Busy { app, .. }) => {
                    show_busy_message(&format_busy_message(app.as_deref()));
                    std::process::exit(0);
                }
                Err(err) => {
                    eprintln!("[shared-lock] 获取数据锁失败: {err}");
                    std::process::exit(1);
                }
            };
            let dist_dir = resolve_dist_dir(&handle);
            let version = env!("CARGO_PKG_VERSION");

            let store = Arc::new(Store::open(data_dir.clone()));
            let logger = Arc::new(Logger::init(&exe_dir, &data_dir, version));
            let http = reqwest::Client::builder()
                .pool_max_idle_per_host(4)
                .build()
                .expect("failed to build reqwest client");

            let (cap_cfg, close_with_steamvr) = store.read(|db| {
                (
                    CaptureConfig {
                        enabled: db.settings.capture.enabled,
                        clipboard: db.settings.capture.clipboard,
                        browser: db.settings.capture.browser,
                        auto_import: db.settings.capture.auto_import,
                    },
                    db.settings.steamvr.close_with_steam_vr,
                )
            });

            // Start embedded axum server on random loopback port
            let api_state = AppState {
                store: Arc::clone(&store),
                logger: Arc::clone(&logger),
                http,
                dist_dir,
            };

            let (port_tx, port_rx) = std::sync::mpsc::channel::<u16>();
            let logger_srv = Arc::clone(&logger);
            std::thread::spawn(move || {
                let rt = tokio::runtime::Builder::new_multi_thread()
                    .worker_threads(2)
                    .enable_all()
                    .build()
                    .expect("failed to build tokio runtime");
                rt.block_on(async move {
                    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
                        .await
                        .expect("failed to bind local server");
                    let port = listener.local_addr().expect("no local addr").port();
                    let _ = port_tx.send(port);
                    logger_srv.info("server.start", json!({ "port": port }));
                    let router = build_router(api_state);
                    let _ = axum::serve(listener, router).await;
                });
            });

            let port = port_rx.recv().expect("server did not report port");
            let url = format!("http://127.0.0.1:{port}");

            // Create main window with injected electronAPI shim (zero frontend edits needed!)
            WebviewWindowBuilder::new(
                app,
                "main",
                WebviewUrl::External(url.parse().expect("invalid local url")),
            )
            .title("世界藏书馆")
            .inner_size(1280.0, 800.0)
            .min_inner_size(960.0, 600.0)
            .initialization_script(BRIDGE_SHIM_JS)
            .build()?;

            // Start native capture manager (arboard + Win32 UIAutomation, zero PowerShell!)
            let emit_handle = handle.clone();
            let emit_logger = Arc::clone(&logger);
            let capture_mgr = CaptureManager::start(cap_cfg, move |cand| {
                emit_logger.info(
                    "capture.candidate",
                    json!({ "source": cand.source, "worldId": cand.world_id }),
                );
                let _ = emit_handle.emit("capture:candidate", &cand);
                if let Some(win) = emit_handle.get_webview_window("main") {
                    if !win.is_focused().unwrap_or(true) {
                        let _ = win.request_user_attention(Some(UserAttentionType::Informational));
                    }
                }
            });

            let rt_state = Arc::new(RuntimeState {
                logger,
                capture: Mutex::new(Some(capture_mgr)),
                steamvr_watcher: Mutex::new(None),
                launched_by_steamvr: Mutex::new(initial_launched_by_steamvr),
                close_with_steamvr: Mutex::new(close_with_steamvr),
                shared_lock,
                app_handle: handle,
            });
            rt_state.sync_steamvr_watcher();
            app.manage(rt_state);

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            copy_text,
            read_text,
            open_external,
            launch_vrchat,
            open_log_dir,
            read_log_tail,
            apply_capture_settings,
            get_steamvr_status,
            set_steamvr_autolaunch,
            apply_steamvr_settings,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
