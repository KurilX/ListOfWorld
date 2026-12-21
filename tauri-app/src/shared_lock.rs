// 跨进程共享数据锁：Tauri 版与 Electron 版共用同一份 db.json 时，
// 保证同一时间只有一个版本在运行。锁文件与 Electron 的
// electron/shared-lock.cjs 使用同一格式（listofworld.lock）。
use serde_json::{json, Value};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const LOCK_FILE_NAME: &str = "listofworld.lock";

pub struct SharedLock {
    file: PathBuf,
    token: String,
}

impl SharedLock {
    pub fn release(&self) {
        if let Some(info) = read_lock_info(&self.file) {
            if info.get("token").and_then(|v| v.as_str()) == Some(self.token.as_str()) {
                let _ = fs::remove_file(&self.file);
            }
        }
    }
}

impl Drop for SharedLock {
    fn drop(&mut self) {
        self.release();
    }
}

pub enum LockOutcome {
    Acquired(SharedLock),
    Busy { app: Option<String> },
}

fn read_lock_info(file: &Path) -> Option<Value> {
    let raw = fs::read_to_string(file).ok()?;
    let trimmed = raw.trim_start_matches('\u{feff}');
    serde_json::from_str(trimmed).ok()
}

#[cfg(windows)]
fn is_pid_alive(pid: u32) -> bool {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };

    if pid == 0 {
        return false;
    }
    unsafe {
        let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else {
            return false;
        };
        let mut entry = PROCESSENTRY32W::default();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut alive = false;
        if Process32FirstW(snap, &mut entry).is_ok() {
            loop {
                if entry.th32ProcessID == pid {
                    alive = true;
                    break;
                }
                if Process32NextW(snap, &mut entry).is_err() {
                    break;
                }
            }
        }
        let _ = CloseHandle(snap);
        alive
    }
}

#[cfg(not(windows))]
fn is_pid_alive(pid: u32) -> bool {
    pid != 0 && Path::new(&format!("/proc/{pid}")).exists()
}

fn make_token() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let random: u64 = rand::random();
    format!("{nanos:x}{random:016x}")
}

fn started_at() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

/// 尝试获取共享数据目录的跨进程锁。
/// - Ok(Acquired)：拿到锁，Drop 或 exit 回调时自动释放
/// - Ok(Busy)：已有存活进程持有锁，调用方应提示后退出
/// - Err：锁文件所在目录不可写等 IO 错误
pub fn acquire(data_dir: &Path) -> Result<LockOutcome, String> {
    fs::create_dir_all(data_dir).map_err(|e| format!("创建数据目录失败: {e}"))?;
    let lock_file = data_dir.join(LOCK_FILE_NAME);
    let token = make_token();
    let payload = json!({
        "pid": std::process::id(),
        "app": "tauri",
        "token": token,
        "startedAt": started_at(),
    })
    .to_string();
    // 先写临时文件再硬链接为锁文件，保证锁文件一旦出现内容就是完整的
    let tmp_file = data_dir.join(format!(".{LOCK_FILE_NAME}.{}.tmp", std::process::id()));

    for _ in 0..3 {
        let mut tmp = match fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .open(&tmp_file)
        {
            Ok(f) => f,
            Err(err) => return Err(err.to_string()),
        };
        if let Err(err) = tmp.write_all(payload.as_bytes()).and_then(|_| tmp.flush()) {
            let _ = fs::remove_file(&tmp_file);
            return Err(err.to_string());
        }
        drop(tmp);

        match fs::hard_link(&tmp_file, &lock_file) {
            Ok(()) => {
                let _ = fs::remove_file(&tmp_file);
                return Ok(LockOutcome::Acquired(SharedLock {
                    file: lock_file,
                    token,
                }));
            }
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
                let _ = fs::remove_file(&tmp_file);
                let info = read_lock_info(&lock_file);
                let pid = info
                    .as_ref()
                    .and_then(|v| v.get("pid"))
                    .and_then(|v| v.as_u64())
                    .map(|v| v as u32);
                if let Some(pid) = pid {
                    if is_pid_alive(pid) {
                        let app = info
                            .as_ref()
                            .and_then(|v| v.get("app"))
                            .and_then(|v| v.as_str())
                            .map(|s| s.to_string());
                        return Ok(LockOutcome::Busy { app });
                    }
                }
                // 锁持有进程已退出或锁文件损坏：清理过期锁后重试
                let _ = fs::remove_file(&lock_file);
            }
            Err(_) => {
                // 某些文件系统不支持硬链接：退回独占创建
                match fs::OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&lock_file)
                {
                    Ok(mut file) => {
                        let _ = file.write_all(payload.as_bytes());
                        let _ = file.flush();
                        let _ = fs::remove_file(&tmp_file);
                        return Ok(LockOutcome::Acquired(SharedLock {
                            file: lock_file,
                            token,
                        }));
                    }
                    Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
                        let _ = fs::remove_file(&tmp_file);
                        let info = read_lock_info(&lock_file);
                        let app = info
                            .as_ref()
                            .and_then(|v| v.get("app"))
                            .and_then(|v| v.as_str())
                            .map(|s| s.to_string());
                        return Ok(LockOutcome::Busy { app });
                    }
                    Err(err) => {
                        let _ = fs::remove_file(&tmp_file);
                        return Err(err.to_string());
                    }
                }
            }
        }
    }

    Ok(LockOutcome::Busy {
        app: read_lock_info(&lock_file)
            .and_then(|v| v.get("app").and_then(|a| a.as_str()).map(|s| s.to_string())),
    })
}

pub fn format_busy_message(app: Option<&str>) -> String {
    let who = match app {
        Some("tauri") => "Tauri 版",
        Some("electron") => "Electron 版",
        _ => "另一个实例",
    };
    format!("另一个版本正在运行（{who}正在占用共享数据）。\n请先关闭它，再启动本程序。")
}

#[cfg(windows)]
pub fn show_busy_message(message: &str) {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        MessageBoxW, MB_ICONWARNING, MB_OK, MB_SETFOREGROUND, MB_TOPMOST,
    };

    let wide = |s: &str| -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    };
    let text = wide(message);
    let caption = wide("世界藏书馆");
    unsafe {
        MessageBoxW(
            HWND(std::ptr::null_mut()),
            PCWSTR(text.as_ptr()),
            PCWSTR(caption.as_ptr()),
            MB_OK | MB_ICONWARNING | MB_SETFOREGROUND | MB_TOPMOST,
        );
    }
}

#[cfg(not(windows))]
pub fn show_busy_message(message: &str) {
    eprintln!("{message}");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(".lock-tests")
            .join(format!("{name}-{}", make_token()));
        let _ = fs::create_dir_all(&dir);
        dir
    }

    #[test]
    fn acquires_busy_and_releases() {
        let dir = temp_dir("basic");
        let lock = match acquire(&dir).unwrap() {
            LockOutcome::Acquired(l) => l,
            _ => panic!("first acquire should succeed"),
        };
        // 同进程再次获取应判定为忙（模拟另一个版本的进程）
        match acquire(&dir).unwrap() {
            LockOutcome::Busy { app } => assert_eq!(app.as_deref(), Some("tauri")),
            _ => panic!("second acquire should be busy"),
        }
        lock.release();
        assert!(!dir.join(LOCK_FILE_NAME).exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn cleans_stale_lock() {
        let dir = temp_dir("stale");
        let lock_file = dir.join(LOCK_FILE_NAME);
        // 写入一个不存在的 PID，模拟持有锁的进程异常退出
        fs::write(
            &lock_file,
            r#"{"pid":4294967295,"app":"electron","token":"stale","startedAt":""}"#,
        )
        .unwrap();
        match acquire(&dir).unwrap() {
            LockOutcome::Acquired(l) => l.release(),
            _ => panic!("stale lock should be cleaned up"),
        }
        assert!(!lock_file.exists());
        let _ = fs::remove_dir_all(&dir);
    }
}
