# ListOfWorld — Tauri + Rust（实验性并行版本）

这是一个独立放在 `tauri-app/` 子目录中的 **Tauri v2 + Rust** 重写版本，用于在不影响现有 Electron 版本的前提下进行低内存替代与验证。

## 架构特点
- **零前端改动**：复用现有 `web/dist`，启动时通过 `initialization_script` 注入兼容的 `window.electronAPI` 桥接层。
- **Rust 后端**：内置轻量 `axum` HTTP 服务（仅监听 `127.0.0.1:0`），完整实现 `/api/*`（`store.rs` / `api.rs` / `vrchat.rs` / `scraper.rs` / `logger.rs`）。
- **原生 Windows 集成（无常驻 PowerShell、无周期性 `tasklist`）**：
  - `src/capture.rs`：原生 `arboard` 剪贴板监听 + 原生 Windows UIAutomation COM 浏览器地址栏捕获（修复了原 `uia-url-worker.ps1` 的 `hwnd` 缓存泄漏，增加 PID 缓存与空闲退避）。
  - `src/vrchat_launch.rs`：命名管道 `\\.\pipe\VRChatURLLaunchPipe` → 注册表 `launch.exe` → 系统协议兜底。
  - `src/steamvr.rs`：`.vrmanifest` / `appconfig.json` / `.vrappconfig` 管理 + ToolHelp32 原生进程快照检测 `vrserver.exe`。
  - `src/logger.rs`：JSONL 追加日志 + 从文件末尾按块倒序读取（避免全量读入大日志文件）。
- **隔离标识**：`identifier` 为 `com.kurilx.listofworld.tauri`，安装目录与注册表项与 Electron 版隔离；打包版数据目录与 Electron 共用 `%APPDATA%/vrchat-world-collection/data`，并通过 `listofworld.lock` 跨进程锁保证同一时间只运行一个版本（后启动的版本会提示“另一个版本正在运行”并退出）。

## 本地打包与检查
```bash
# 仅检查环境
node tauri-app/scripts/build.mjs --check

# 一键构建（已装 cargo-tauri 时产出 NSIS 安装包；未装时自动回退为便携版 release/tauri-portable）
node tauri-app/scripts/build.mjs

# 强制生成便携版（跳过 NSIS）
node tauri-app/scripts/build.mjs --portable

# 复用已有 web/dist
node tauri-app/scripts/build.mjs --skip-web
```

## CI 自动打包
已合并进统一工作流 `.github/workflows/release.yml`：每次构建同时产出 Electron 与 Tauri 两版，并在同一个 GitHub Release 里发布（Tauri 产物为 `ListOfWorld_<版本>_x64-setup.exe` 安装包与 `ListOfWorld-tauri-portable-win.zip` 便携包）。推送 `vX.Y.Z` 标签时两者一起作为正式版发布，推送 main 时为 test 预发布版。
