use once_cell::sync::Lazy;
use regex::Regex;
use serde::Serialize;
use std::collections::HashSet;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use url::Url;

static WORLD_ID_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)(?:wrld|world)_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
        .unwrap()
});
static WORLD_ID_LOOSE_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)(?:wrld|world)_[\w-]+").unwrap());
static BROWSER_DETAIL_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)^/(?:home/)?world/((?:wrld|world)_[\w-]+)").unwrap());
static SHORT_LINK_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)^/((?:wrld|world)_[\w-]+)").unwrap());
static BARE_ID_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"^(?:wrld|world)_[\w-]+$").unwrap());

const MAX_SEEN_IDS: usize = 512;

#[derive(Debug, Clone)]
pub struct CaptureConfig {
    pub enabled: bool,
    pub clipboard: bool,
    pub browser: bool,
    pub auto_import: bool,
}

impl Default for CaptureConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            clipboard: true,
            browser: true,
            auto_import: false,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureCandidate {
    pub source: String,
    pub world_id: String,
    pub raw: String,
}

pub fn pick_world_id(text: &str) -> Option<String> {
    if text.is_empty() {
        return None;
    }
    WORLD_ID_RE
        .find(text)
        .or_else(|| WORLD_ID_LOOSE_RE.find(text))
        .map(|m| m.as_str().to_string())
}

pub fn world_id_from_browser_url(raw: &str) -> Option<String> {
    let mut u = raw.trim().to_string();
    if u.is_empty() {
        return None;
    }
    if !Regex::new(r"(?i)^[a-z][a-z0-9+.-]*:")
        .ok()
        .map(|re| re.is_match(&u))
        .unwrap_or(false)
    {
        u = format!("https://{u}");
    }
    let parsed = Url::parse(&u).ok()?;
    let host = parsed.host_str()?.to_ascii_lowercase();
    let is_vrc = host == "vrchat.com" || host.ends_with(".vrchat.com") || host == "vrch.at";
    if !is_vrc {
        return None;
    }

    let path = parsed.path();
    if let Some(cap) = BROWSER_DETAIL_RE.captures(path) {
        return cap.get(1).map(|m| m.as_str().to_string());
    }

    if path.eq_ignore_ascii_case("/home/launch") || path.eq_ignore_ascii_case("/home/launch/") {
        let qs = parsed.query().or_else(|| {
            parsed
                .fragment()
                .and_then(|f| f.split_once('?').map(|(_, q)| q))
        });
        if let Some(q) = qs {
            for (k, v) in url::form_urlencoded::parse(q.as_bytes()) {
                if k == "worldId" || k == "id" {
                    if let Some(m) = WORLD_ID_LOOSE_RE.find(&v) {
                        return Some(m.as_str().to_string());
                    }
                }
            }
        }
    }

    if host == "vrch.at" {
        if let Some(cap) = SHORT_LINK_RE.captures(path) {
            return cap.get(1).map(|m| m.as_str().to_string());
        }
    }
    None
}

pub fn looks_like_world_link(text: &str) -> bool {
    let t = text.trim();
    if t.is_empty() || t.len() > 300 || t.chars().any(char::is_whitespace) {
        return false;
    }
    if BARE_ID_RE.is_match(t) {
        return true;
    }
    if world_id_from_browser_url(t).is_some() {
        return true;
    }
    let lower = t.to_ascii_lowercase();
    (lower.starts_with("http://") || lower.starts_with("https://")) && WORLD_ID_LOOSE_RE.is_match(t)
}

pub struct CaptureManager {
    config: Arc<Mutex<CaptureConfig>>,
}

impl CaptureManager {
    pub fn start<F>(initial: CaptureConfig, emit: F) -> Self
    where
        F: Fn(CaptureCandidate) + Send + Sync + 'static,
    {
        let config = Arc::new(Mutex::new(initial));
        let emit = Arc::new(emit);

        // 1) Native clipboard watcher (lightweight arboard, no Electron/PS)
        {
            let cfg = Arc::clone(&config);
            let emit = Arc::clone(&emit);
            std::thread::spawn(move || {
                let mut last_clip = arboard::Clipboard::new()
                    .ok()
                    .and_then(|mut cb| cb.get_text().ok())
                    .unwrap_or_default();
                let mut idle_ticks = 0u32;
                loop {
                    let (enabled, want_clip) = {
                        let g = cfg.lock().unwrap_or_else(|e| e.into_inner());
                        (g.enabled, g.clipboard)
                    };
                    if enabled && want_clip {
                        if let Ok(mut cb) = arboard::Clipboard::new() {
                            if let Ok(txt) = cb.get_text() {
                                if !txt.is_empty() && txt != last_clip {
                                    last_clip = txt.clone();
                                    idle_ticks = 0;
                                    if looks_like_world_link(&txt) {
                                        if let Some(wid) = pick_world_id(&txt) {
                                            emit(CaptureCandidate {
                                                source: "clipboard".to_string(),
                                                world_id: wid,
                                                raw: txt.trim().chars().take(300).collect(),
                                            });
                                        }
                                    }
                                } else {
                                    idle_ticks = idle_ticks.saturating_add(1);
                                }
                            }
                        }
                    }
                    let sleep_ms = if idle_ticks > 10 { 2000 } else { 1200 };
                    std::thread::sleep(Duration::from_millis(sleep_ms));
                }
            });
        }

        // 2) Native Windows UIAutomation browser URL watcher (NO PowerShell!)
        #[cfg(windows)]
        {
            let cfg = Arc::clone(&config);
            let emit = Arc::clone(&emit);
            std::thread::spawn(move || {
                run_windows_browser_watcher(cfg, emit);
            });
        }

        Self { config }
    }

    pub fn update(&self, next: CaptureConfig) {
        let mut g = self.config.lock().unwrap_or_else(|e| e.into_inner());
        *g = next;
    }
}

#[cfg(windows)]
fn run_windows_browser_watcher<F>(config: Arc<Mutex<CaptureConfig>>, emit: Arc<F>)
where
    F: Fn(CaptureCandidate) + Send + Sync + 'static,
{
    use std::collections::HashMap;
    use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, BOOL};
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
    };
    use windows::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows::Win32::UI::Accessibility::{
        CUIAutomation, IUIAutomation, IUIAutomationValuePattern, TreeScope_Descendants,
        UIA_ControlTypePropertyId, UIA_EditControlTypeId, UIA_ValuePatternId,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindowThreadProcessId, IsIconic, IsWindow, IsWindowVisible,
    };
    use windows::core::{Interface, VARIANT};

    const BROWSERS: &[&str] = &[
        "chrome.exe",
        "msedge.exe",
        "brave.exe",
        "opera.exe",
        "vivaldi.exe",
        "firefox.exe",
        "thorium.exe",
        "librewolf.exe",
        "arc.exe",
    ];

    fn is_url_like(v: &str) -> bool {
        if v.len() < 4 || v.chars().any(char::is_whitespace) {
            return false;
        }
        let lower = v.to_ascii_lowercase();
        if lower.contains("://") {
            return true;
        }
        lower.contains("vrchat.com/") || lower.contains("vrch.at/")
    }

    fn process_name_for_pid(pid: u32, cache: &mut HashMap<u32, String>) -> Option<String> {
        if let Some(n) = cache.get(&pid) {
            return Some(n.clone());
        }
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
            let mut buf = [0u16; 260];
            let mut size = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(
                handle,
                PROCESS_NAME_WIN32,
                windows::core::PWSTR(buf.as_mut_ptr()),
                &mut size,
            )
            .is_ok();
            let _ = CloseHandle(handle);
            if !ok {
                return None;
            }
            let full = String::from_utf16_lossy(&buf[..size as usize]);
            let base = full
                .rsplit(['\\', '/'])
                .next()
                .unwrap_or("")
                .to_ascii_lowercase();
            if cache.len() > 256 {
                cache.clear();
            }
            cache.insert(pid, base.clone());
            Some(base)
        }
    }

    unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let out = &mut *(lparam.0 as *mut Vec<(isize, u32)>);
        if IsWindowVisible(hwnd).as_bool() && !IsIconic(hwnd).as_bool() {
            let mut pid = 0u32;
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
            if pid != 0 {
                out.push((hwnd.0 as isize, pid));
            }
        }
        BOOL(1)
    }

    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let Ok(uia): Result<IUIAutomation, _> =
            CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)
        else {
            return;
        };

        let Ok(edit_cond) =
            uia.CreatePropertyCondition(UIA_ControlTypePropertyId, &VARIANT::from(UIA_EditControlTypeId.0))
        else {
            return;
        };

        let mut pid_cache: HashMap<u32, String> = HashMap::new();
        let mut last_seen: HashMap<isize, String> = HashMap::new();
        let mut seen_ids: HashSet<String> = HashSet::new();
        let mut seen_order: Vec<String> = Vec::new();
        let mut warm = false;

        loop {
            let (enabled, want_browser) = {
                let g = config.lock().unwrap_or_else(|e| e.into_inner());
                (g.enabled, g.browser)
            };
            if !enabled || !want_browser {
                // Drop cached handles while disabled to free memory immediately
                last_seen.clear();
                std::thread::sleep(Duration::from_millis(2000));
                continue;
            }

            // Collect visible, non-minimized top-level windows
            let mut raw_windows: Vec<(isize, u32)> = Vec::new();
            let _ = EnumWindows(Some(enum_proc), LPARAM(&mut raw_windows as *mut _ as isize));

            let mut browser_hwnds: Vec<isize> = Vec::new();
            for (h, pid) in raw_windows {
                if let Some(name) = process_name_for_pid(pid, &mut pid_cache) {
                    if BROWSERS.contains(&name.as_str()) {
                        browser_hwnds.push(h);
                    }
                }
            }

            // Prune closed windows (fixes the handle/cache leak from uia-url-worker.ps1)
            last_seen.retain(|&h, _| IsWindow(HWND(h as *mut _)).as_bool());

            for h in &browser_hwnds {
                let Ok(win_el) = uia.ElementFromHandle(HWND(*h as *mut _)) else {
                    continue;
                };
                let Ok(edits) = win_el.FindAll(TreeScope_Descendants, &edit_cond) else {
                    continue;
                };
                let count = edits.Length().unwrap_or(0);
                let mut found_url: Option<String> = None;
                for i in 0..count {
                    let Ok(el) = edits.GetElement(i) else { continue };
                    let Ok(pat_unk) = el.GetCurrentPattern(UIA_ValuePatternId) else {
                        continue;
                    };
                    let Ok(vp) = pat_unk.cast::<IUIAutomationValuePattern>() else {
                        continue;
                    };
                    let Ok(val_bstr) = vp.CurrentValue() else { continue };
                    let val = val_bstr.to_string();
                    if is_url_like(&val) {
                        found_url = Some(val);
                        break;
                    }
                }

                if let Some(url) = found_url {
                    if last_seen.get(h).map(|s| s.as_str()) == Some(url.as_str()) {
                        continue;
                    }
                    last_seen.insert(*h, url.clone());
                    if warm {
                        if let Some(wid) = world_id_from_browser_url(&url) {
                            if !seen_ids.contains(&wid) {
                                if seen_order.len() >= MAX_SEEN_IDS {
                                    let old = seen_order.remove(0);
                                    seen_ids.remove(&old);
                                }
                                seen_ids.insert(wid.clone());
                                seen_order.push(wid.clone());
                                emit(CaptureCandidate {
                                    source: "browser".to_string(),
                                    world_id: wid,
                                    raw: url.chars().take(300).collect(),
                                });
                            }
                        }
                    }
                }
            }

            if !warm {
                warm = true;
            }

            let sleep_ms = if browser_hwnds.is_empty() { 4000 } else { 1500 };
            std::thread::sleep(Duration::from_millis(sleep_ms));
        }
    }
}
