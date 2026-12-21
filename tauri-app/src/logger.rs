use chrono::{Local, Utc};
use once_cell::sync::Lazy;
use regex::Regex;
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

static SENSITIVE_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new("(?i)^(password|passwd|pwd|token|authCookie|twoFactorAuth|code|otp|secret|authorization|cookie)$")
        .unwrap()
});

#[derive(Debug, Clone, Serialize)]
pub struct LogFileInfo {
    pub name: String,
    pub size: u64,
    pub mtime: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogInfo {
    pub dir: String,
    pub file: String,
    pub files: Vec<LogFileInfo>,
    pub fallback_reason: Option<String>,
    pub level: String,
}

struct LoggerInner {
    dir: PathBuf,
    file: PathBuf,
    fallback_reason: Option<String>,
    level: String,
}

pub struct Logger {
    inner: Mutex<LoggerInner>,
}

fn try_write_probe(dir: &Path) -> bool {
    if fs::create_dir_all(dir).is_err() {
        return false;
    }
    let probe = dir.join(".write-probe");
    if fs::write(&probe, "ok").is_ok() {
        let _ = fs::remove_file(&probe);
        true
    } else {
        false
    }
}

fn is_on_system_drive(p: &Path) -> bool {
    let s = p.to_string_lossy();
    let bytes = s.as_bytes();
    bytes.len() >= 2 && (bytes[0] == b'c' || bytes[0] == b'C') && bytes[1] == b':'
}

fn find_non_system_drive_candidate(exe_dir: &Path) -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(root) = exe_dir.ancestors().last() {
        if !is_on_system_drive(root) {
            candidates.push(root.join("ListOfWorld-Logs"));
        }
    }
    for d in ["D:\\", "E:\\", "F:\\", "G:\\"] {
        let dp = Path::new(d);
        if dp.exists() {
            candidates.push(dp.join("ListOfWorld-Logs"));
        }
    }
    for c in candidates {
        if try_write_probe(&c) {
            return Some(c);
        }
    }
    None
}

impl Logger {
    pub fn init(exe_dir: &Path, data_dir: &Path, app_version: &str) -> Self {
        let mut fallback_reason: Option<String> = None;
        let mut picked: Option<PathBuf> = None;

        if let Ok(explicit) = std::env::var("LOG_DIR") {
            let p = PathBuf::from(&explicit);
            if try_write_probe(&p) {
                picked = Some(p);
            } else {
                fallback_reason = Some(format!("指定的 LOG_DIR 不可写: {explicit}"));
            }
        }

        if picked.is_none() {
            let install_logs = exe_dir.join("logs");
            if !is_on_system_drive(exe_dir) {
                if try_write_probe(&install_logs) {
                    picked = Some(install_logs);
                } else {
                    fallback_reason = Some(format!("安装目录不可写: {}", install_logs.display()));
                }
            } else if let Some(alt) = find_non_system_drive_candidate(exe_dir) {
                picked = Some(alt);
                fallback_reason =
                    Some("安装目录位于 C 盘，已改用非系统盘以确保日志不写入 C 盘".to_string());
            } else if try_write_probe(&install_logs) {
                picked = Some(install_logs);
                fallback_reason =
                    Some("未找到可用的非系统盘，日志暂存于 C 盘安装目录，可手动迁移".to_string());
            }
        }

        if picked.is_none() {
            let fallback = data_dir.join("logs");
            let _ = try_write_probe(&fallback);
            picked = Some(fallback);
            fallback_reason = Some("无法使用安装目录/非系统盘，已落到数据目录".to_string());
        }

        let dir = picked.unwrap();
        let stamp = Local::now().format("%Y%m%d-%H%M%S").to_string();
        let file = dir.join(format!("app-{stamp}.jsonl"));

        let logger = Self {
            inner: Mutex::new(LoggerInner {
                dir,
                file,
                fallback_reason: fallback_reason.clone(),
                level: "info".to_string(),
            }),
        };

        logger.info(
            "logger.init",
            json!({
                "pid": std::process::id(),
                "platform": std::env::consts::OS,
                "runtime": "tauri-rust",
                "appVersion": app_version,
                "exeDir": exe_dir.to_string_lossy(),
                "fallbackReason": fallback_reason
            }),
        );

        logger
    }

    pub fn info(&self, event: &str, data: Value) {
        self.write("info", event, data);
    }

    #[allow(dead_code)]
    pub fn warn(&self, event: &str, data: Value) {
        self.write("warn", event, data);
    }

    #[allow(dead_code)]
    pub fn error(&self, event: &str, data: Value) {
        self.write("error", event, data);
    }

    pub fn write(&self, level: &str, event: &str, data: Value) {
        let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let line = json!({
            "t": Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
            "level": level,
            "event": event,
            "data": sanitize(data, 0)
        });
        if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(&guard.file) {
            let _ = writeln!(f, "{line}");
        }
    }

    pub fn dir(&self) -> PathBuf {
        let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.dir.clone()
    }

    pub fn info_summary(&self) -> LogInfo {
        let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let mut files = Vec::new();
        if let Ok(entries) = fs::read_dir(&guard.dir) {
            for e in entries.flatten() {
                let path = e.path();
                if path.extension().and_then(|s| s.to_str()) != Some("jsonl") {
                    continue;
                }
                if let Ok(meta) = e.metadata() {
                    let mtime: String = meta
                        .modified()
                        .ok()
                        .map(|t| {
                            let dt: chrono::DateTime<Utc> = t.into();
                            dt.to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
                        })
                        .unwrap_or_default();
                    files.push(LogFileInfo {
                        name: e.file_name().to_string_lossy().to_string(),
                        size: meta.len(),
                        mtime,
                    });
                }
            }
        }
        files.sort_by(|a, b| b.mtime.cmp(&a.mtime));
        LogInfo {
            dir: guard.dir.to_string_lossy().to_string(),
            file: guard.file.to_string_lossy().to_string(),
            files,
            fallback_reason: guard.fallback_reason.clone(),
            level: guard.level.clone(),
        }
    }

    /// Read only the last `max_lines` lines from the newest log file using a bounded
    /// reverse block scan instead of loading the whole file into memory.
    pub fn read_tail(&self, max_lines: usize) -> Result<(PathBuf, PathBuf, usize, Vec<String>), String> {
        let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let dir = guard.dir.clone();
        let mut target = guard.file.clone();
        if !target.exists() {
            let mut candidates: Vec<(std::time::SystemTime, PathBuf)> = Vec::new();
            if let Ok(entries) = fs::read_dir(&dir) {
                for e in entries.flatten() {
                    let p = e.path();
                    if p.extension().and_then(|s| s.to_str()) == Some("jsonl") {
                        let m = e
                            .metadata()
                            .and_then(|m| m.modified())
                            .unwrap_or(std::time::UNIX_EPOCH);
                        candidates.push((m, p));
                    }
                }
            }
            candidates.sort_by(|a, b| b.0.cmp(&a.0));
            target = candidates
                .first()
                .map(|c| c.1.clone())
                .ok_or_else(|| "暂无日志文件".to_string())?;
        }
        drop(guard);

        let lines = read_last_lines(&target, max_lines.clamp(1, 5000))?;
        let total = lines.len();
        Ok((dir, target, total, lines))
    }
}

fn read_last_lines(path: &Path, max_lines: usize) -> Result<Vec<String>, String> {
    let mut file = File::open(path).map_err(|e| format!("打开日志失败: {e}"))?;
    let file_len = file.metadata().map_err(|e| format!("读取元数据失败: {e}"))?.len();
    if file_len == 0 {
        return Ok(Vec::new());
    }

    const CHUNK_SIZE: u64 = 32 * 1024;
    const MAX_READ_BYTES: u64 = 2 * 1024 * 1024; // hard cap so memory stays bounded
    let mut pos = file_len;
    let mut bytes_read_total = 0u64;
    let mut collected = Vec::<u8>::new();
    let mut newline_count = 0usize;

    while pos > 0 && newline_count <= max_lines && bytes_read_total < MAX_READ_BYTES {
        let to_read = CHUNK_SIZE.min(pos);
        pos -= to_read;
        file.seek(SeekFrom::Start(pos)).map_err(|e| e.to_string())?;
        let mut buf = vec![0u8; to_read as usize];
        file.read_exact(&mut buf).map_err(|e| e.to_string())?;
        newline_count += buf.iter().filter(|&&b| b == b'\n').count();
        bytes_read_total += to_read;
        let mut merged = buf;
        merged.extend_from_slice(&collected);
        collected = merged;
    }

    let text = String::from_utf8_lossy(&collected);
    let mut lines: Vec<String> = text
        .lines()
        .map(|l| l.trim_end_matches('\r').to_string())
        .filter(|l| !l.is_empty())
        .collect();
    if lines.len() > max_lines {
        lines = lines.split_off(lines.len() - max_lines);
    }
    Ok(lines)
}

fn sanitize(val: Value, depth: usize) -> Value {
    if depth > 6 {
        return val;
    }
    match val {
        Value::Array(arr) => Value::Array(
            arr.into_iter()
                .take(50)
                .map(|v| sanitize(v, depth + 1))
                .collect(),
        ),
        Value::Object(map) => {
            let mut out = Map::new();
            for (k, v) in map {
                if SENSITIVE_RE.is_match(&k) {
                    out.insert(k, Value::String("***masked***".to_string()));
                } else {
                    out.insert(k, sanitize(v, depth + 1));
                }
            }
            Value::Object(out)
        }
        Value::String(s) if s.chars().count() > 2000 => {
            let truncated: String = s.chars().take(2000).collect();
            Value::String(format!("{truncated}…(truncated)"))
        }
        other => other,
    }
}
