use serde_json::{json, Value};
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;

const PIPE_PATH: &str = r"\\.\pipe\VRChatURLLaunchPipe";

const COMMON_VRCHAT_DIRS: &[&str] = &[
    r"C:\Program Files (x86)\Steam\steamapps\common\VRChat",
    r"C:\Program Files\Steam\steamapps\common\VRChat",
    r"D:\SteamLibrary\steamapps\common\VRChat",
    r"D:\Steam\steamapps\common\VRChat",
    r"E:\SteamLibrary\steamapps\common\VRChat",
    r"E:\Steam\steamapps\common\VRChat",
];

pub fn with_attach(launch_url: &str) -> String {
    if launch_url.contains("?attach=1") || launch_url.contains("&attach=1") {
        return launch_url.to_string();
    }
    if launch_url.contains('?') {
        format!("{launch_url}&attach=1")
    } else {
        format!("{launch_url}?attach=1")
    }
}

fn send_via_pipe(launch_url: &str) -> Result<(), String> {
    let mut pipe = OpenOptions::new()
        .read(true)
        .write(true)
        .open(PIPE_PATH)
        .map_err(|e| format!("pipe-error: {e}"))?;
    pipe.write_all(launch_url.as_bytes())
        .map_err(|e| format!("pipe-write-failed: {e}"))?;
    let _ = pipe.flush();
    let mut ack = [0u8; 1];
    pipe.read_exact(&mut ack)
        .map_err(|e| format!("pipe-closed-without-receipt: {e}"))?;
    if ack[0] == 1 {
        Ok(())
    } else {
        Err(format!("pipe-rejected: {}", ack[0]))
    }
}

fn find_launcher_exe() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        // 1) 先读注册表（官方安装会写 HKCR\vrchat\shell\open\command，
        //    部分环境只有 HKCU\Software\Classes\vrchat\...），避免依赖
        //    外部 reg.exe 的输出编码/本地化差异。
        if let Some(p) = find_launcher_from_registry() {
            return Some(p);
        }
    }

    for dir in COMMON_VRCHAT_DIRS {
        let exe = Path::new(dir).join("launch.exe");
        if exe.exists() {
            return Some(exe);
        }
    }
    None
}

#[cfg(windows)]
fn parse_launch_exe_from_command_line(raw: &str) -> Option<PathBuf> {
    // 形如："F:\...\VRChat\launch.exe" "%1" %*
    if let Ok(re) = regex::Regex::new(r#"(?i)"([^"]*launch\.exe)""#) {
        if let Some(cap) = re.captures(raw) {
            if let Some(m) = cap.get(1) {
                let p = PathBuf::from(m.as_str());
                if p.exists() {
                    return Some(p);
                }
            }
        }
    }
    None
}

#[cfg(windows)]
fn find_launcher_from_registry() -> Option<PathBuf> {
    use windows::Win32::Foundation::ERROR_SUCCESS;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CLASSES_ROOT, HKEY_CURRENT_USER,
        KEY_READ, REG_SZ, REG_VALUE_TYPE,
    };

    fn read_default_value(key: HKEY) -> Option<String> {
        let mut ty = REG_VALUE_TYPE(0);
        let mut size: u32 = 0;
        unsafe {
            if RegQueryValueExW(key, windows::core::PCWSTR::null(), None, Some(&mut ty), None, Some(&mut size))
                != ERROR_SUCCESS
            {
                return None;
            }
            if ty != REG_SZ || size == 0 {
                return None;
            }
            let mut buf = vec![0u16; (size as usize + 1) / 2 + 1];
            let mut size2 = (buf.len() * 2) as u32;
            if RegQueryValueExW(
                key,
                windows::core::PCWSTR::null(),
                None,
                Some(&mut ty),
                Some(buf.as_mut_ptr() as *mut u8),
                Some(&mut size2),
            ) != ERROR_SUCCESS
            {
                return None;
            }
            let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
            Some(String::from_utf16_lossy(&buf[..end]))
        }
    }

    let subkey: Vec<u16> = "vrchat\\shell\\open\\command\0"
        .encode_utf16()
        .collect();
    for root in [HKEY_CLASSES_ROOT, HKEY_CURRENT_USER] {
        // HKCU 的协议注册位于 Software\Classes 下，HKCR 是合并视图
        let full = if root == HKEY_CURRENT_USER {
            let v: Vec<u16> = "Software\\Classes\\vrchat\\shell\\open\\command\0"
                .encode_utf16()
                .collect();
            v
        } else {
            subkey.clone()
        };
        let mut key = HKEY::default();
        let status = unsafe {
            RegOpenKeyExW(
                root,
                windows::core::PCWSTR(full.as_ptr()),
                0,
                KEY_READ,
                &mut key,
            )
        };
        if status != ERROR_SUCCESS {
            continue;
        }
        let value = read_default_value(key);
        unsafe {
            let _ = RegCloseKey(key);
        }
        if let Some(value) = value {
            if let Some(p) = parse_launch_exe_from_command_line(&value) {
                return Some(p);
            }
        }
    }
    None
}

fn send_via_launcher(launch_url: &str) -> Result<String, String> {
    let launcher = find_launcher_exe().ok_or_else(|| "launch.exe-not-found".to_string())?;
    let launcher_str = launcher.to_string_lossy().to_string();
    Command::new(&launcher)
        .arg(launch_url)
        .spawn()
        .map_err(|e| format!("launch.exe-spawn-failed: {e}"))?;
    Ok(launcher_str)
}

pub fn launch_vrchat(launch_url: &str) -> Value {
    let raw = launch_url.trim();
    if !raw.to_ascii_lowercase().starts_with("vrchat://launch?") {
        return json!({ "ok": false, "error": "不是有效的 VRChat 启动链接" });
    }
    let url = with_attach(raw);

    // 1) Named pipe (zero cold-start)
    let pipe_err = match send_via_pipe(&url) {
        Ok(()) => return json!({ "ok": true, "via": "pipe" }),
        Err(e) => e,
    };

    // 2) launch.exe + attach=1
    let launcher_err = match send_via_launcher(&url) {
        Ok(launcher) => {
            return json!({ "ok": true, "via": "launcher", "launcher": launcher });
        }
        Err(e) => e,
    };

    // 3) System protocol fallback
    match open::that(&url) {
        Ok(()) => json!({
            "ok": true,
            "via": "shell",
            "degraded": true,
            "detail": format!("管道: {pipe_err} / launch.exe: {launcher_err}")
        }),
        Err(e) => {
            let _ = fs::metadata(&url); // no-op to keep fs imported cleanly if needed
            json!({ "ok": false, "error": format!("启动失败: {e}") })
        }
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn parses_quoted_launcher_path() {
        let cmd = r#""F:\SteamLibrary\steamapps\common\VRChat\launch.exe" "%1" %*"#;
        // 路径可能不存在于测试机，只验证正则能提取到 launch.exe
        let re = regex::Regex::new(r#"(?i)"([^"]*launch\.exe)""#).unwrap();
        let cap = re.captures(cmd).expect("should match quoted path");
        assert_eq!(
            cap.get(1).unwrap().as_str(),
            r"F:\SteamLibrary\steamapps\common\VRChat\launch.exe"
        );
    }
}
