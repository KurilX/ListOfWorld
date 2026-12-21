<div align="center">
  <img src="build/icon.png" alt="ListOfWorld Logo" width="88" height="88" />
  <h1>ListOfWorld · 世界藏书馆</h1>
  <p>
    <strong>面向 VRChat 玩家的轻量级本地世界收藏管理与快速进图工具</strong><br />
    支持智能捕获、站内搜索、官方收藏夹同步、游戏内直达及 SteamVR 联动启停
  </p>

  <p>
    <strong>简体中文</strong> ·
    <a href="README.en.md">English</a> ·
    <a href="README.ja.md">日本語</a>
  </p>

  <p>
    <a href="https://github.com/KurilX/ListOfWorld/releases"><img src="https://img.shields.io/github/v/release/KurilX/ListOfWorld?include_prereleases&style=flat-square&color=f0b35e" alt="Release" /></a>
    <img src="https://img.shields.io/badge/Platform-Windows%2010%2F11-0078D6?style=flat-square" alt="Platform" />
    <img src="https://img.shields.io/badge/Electron-45.5-47848F?style=flat-square" alt="Electron" />
    <img src="https://img.shields.io/badge/React-18-61DAFB?style=flat-square" alt="React" />
    <img src="https://img.shields.io/badge/Node.js-%3E%3D18-339933?style=flat-square" alt="Node.js" />
  </p>
</div>

---

## 目录

- [核心特性](#核心特性)
- [界面预览](#界面预览)
- [核心机制说明](#核心机制说明)
- [快速开始](#快速开始)
- [API 接口概览](#api-接口概览)
- [测试与排查](#测试与排查)
- [目录结构](#目录结构)
- [后续规划](#后续规划)

---

## 核心特性

### 1. 收藏体系与资料管理
- **两级目录结构**：支持自定义**收藏列表**与**一级子分组**（新建、重命名、删除），并在“全部收藏”视图下统一检索。
- **世界信息自动补全**：输入 `vrchat.com/world/wrld_...`、`vrch.at/...` 或裸世界 ID（`wrld_...`），优先通过 VRChat 官方 API 抓取封面图、名称、作者、容量、标签与发布状态，网页 meta 自动兜底。
- **批量导入与去重**：支持多行 URL 批量导入；同一世界重复添加会自动拦截（`409`）或跳过；支持随时一键刷新情报。
- **检索与筛选**：支持按名称 / 描述 / 备注 / 标签实时检索，按公开 / 私有状态过滤，支持按添加时间、名称升降序排序（偏好持久化）。

### 2. VRChat 账号与官方收藏同步
- **完整账号登录**：支持标准账号密码登录及邮箱 / TOTP 二次验证（`2FA`），会话信息仅保存在本地。
- **站内搜索直藏**：直接在应用内搜索 VRChat 世界，支持无限滚动加载与选择目标列表 / 子分组一键收藏。
- **官方收藏夹导入**：一键拉取 `worlds1`–`worlds4` 官方收藏夹，按原收藏夹名称映射为子分组，并尽量还原官方页面顺序。

### 3. 游戏联动与智能捕获（桌面版）
- **热切直达游戏内**：点击“在 VRChat 中打开”时，优先通过命名管道 `\\.\pipe\VRChatURLLaunchPipe` 直接向运行中的 VRChat 投递实例链接（不触发冷启动）；失败时依次回退 `launch.exe + attach=1` 与系统 `vrchat://` 协议。
- **剪贴板自动捕获**：复制单个世界链接或 ID 时弹窗提示（多行批量文本不误触发）；弹窗内亦提供“粘贴剪贴板”按钮，方便 VR 环境下免按 `Ctrl+V`。
- **浏览器地址栏捕获**：前台浏览器访问 `vrchat.com/home/world/...` 或 `/home/launch?...` 时自动识别提示导入。通过 `PowerShell + UI Automation`（`electron/uia-url-worker.ps1`）仅做本地只读探测，**不注入浏览器、不上传任何数据**。
- **灵活导入落点**：默认跟随“当前查看的列表 / 子分组”，也可在设置中固定落点或启用“捕获后直接导入”。

### 4. SteamVR 联动启停（`v0.4.4+`）
- **随 SteamVR 自动启动**：在 **设置 → SteamVR 联动** 中一键开启，应用会自动生成 `ListOfWorld.vrmanifest` 并注册到 SteamVR 的 `appconfig.json` 与 `vrappconfig`（可在 SteamVR 设置 → 启动/关闭 中同步管理）。
- **退出 SteamVR 自动关闭**：由 SteamVR 拉起（携带 `--close-with-steamvr`）时，主进程会通过状态机监听 `vrserver.exe` 生命周期，在确认 SteamVR 退出后优雅关闭窗口并释放本地服务；平时手动桌面打开不会受到影响。

### 5. 本地存储与排障友好
- **本地原子存储**：数据存储在本地 JSON（桌面版为 `%APPDATA%/.../data/db.json`，开发/Web 版为 `data/db.json`），采用临时文件 + `rename` 原子写入，并内置数据自愈校验。Electron 与 Tauri 打包版共用同一份数据目录（`%APPDATA%/vrchat-world-collection/data`），并通过跨进程锁保证同一时间只运行一个版本。
- **操作日志面板**：内置操作日志查看器，支持查看/导出 `.jsonl` 运行日志（桌面版优先将日志落盘到非系统盘或安装目录 `logs/`）。

---

## 界面预览

<table>
  <tr>
    <td width="50%">
      <img src="docs/screenshot-main.png" alt="主界面列表视图" />
      <p align="center"><sub>主界面：多列表分组、封面卡片、标签与公私状态徽标</sub></p>
    </td>
    <td width="50%">
      <img src="docs/screenshot-detail-fixed.png" alt="世界详情弹窗" />
      <p align="center"><sub>世界详情：封面固定展示、完整简介、标签与直达操作</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/screenshot-search.png" alt="VRChat 站内搜索" />
      <p align="center"><sub>站内搜索：登录后直接检索 VRChat 世界并选择落点收藏</sub></p>
    </td>
    <td width="50%">
      <img src="docs/screenshot-favimport.png" alt="官方收藏夹一键导入" />
      <p align="center"><sub>官方收藏夹导入：自动识别分组数量并按组同步</sub></p>
    </td>
  </tr>
</table>

---

## 核心机制说明

### 与 VRChat 的双向通信链路
1. **向 VRChat 投递（出站）**：`electron/vrchat-launch.cjs` 优先连接游戏监听的命名管道 `\\.\pipe\VRChatURLLaunchPipe` 并写入带 `attach=1` 的 `vrchat://launch` 链接；若游戏未运行或管道不可用，则回退调用注册表/常见路径探测到的 `VRChat\launch.exe`，最后兜底交给系统协议处理器。
2. **从外部捕获（入站）**：`electron/capture.cjs` 在主进程统一调度剪贴板轮询与浏览器 UIA Worker，并结合世界 ID 去重缓存避免重复弹窗。

### 为什么使用自绘下拉组件（`web/src/Select.jsx`）
原生 `<select>` 会弹出独立于 DOM 的系统级控件窗口，在 Electron 环境下容易受窗口层级、多屏 DPI 缩放以及父容器 `overflow` / `backdrop-filter` 影响而出现展不开或错位问题。因此项目统一使用纯 DOM 渲染、Portal 到 `body` 且支持键盘导航的 `web/src/Select.jsx`。

---

## 快速开始

### 方式一：直接使用桌面版（推荐）
前往 [GitHub Releases](https://github.com/KurilX/ListOfWorld/releases) 下载对应版本的安装包（`*Setup*.exe`）或便携压缩包（`*-win*.zip`），解压/安装即可使用。

### 方式二：本地源码运行与开发
环境要求：**Node.js >= 18**（Windows 10/11 下可使用全部桌面端捕获与 SteamVR 联动特性）。

```bash
# 1. 克隆仓库并安装依赖
git clone https://github.com/KurilX/ListOfWorld.git
cd ListOfWorld
npm install

# 2. 启动开发模式（服务端热重载 + Vite HMR）
npm run dev

# 3. 启动 Electron 桌面调试窗口
npm run electron:dev
```

### 方式三：生产构建与打包
更多打包选项（如仅打包便携版、免安装目录校验等）请查阅 [docs/PACKAGING.md](docs/PACKAGING.md)。

```bash
npm run build        # 构建前端静态资源到 web/dist
npm start            # 启动 Web 服务端 (默认 http://localhost:5182)
npm run package      # 打包 Windows NSIS 安装包与 ZIP 便携版
```

---

## API 接口概览

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `GET` / `PATCH` | `/api/settings` | 读取或局部更新设置（`capture` 捕获开关/落点、`steamvr` 联动配置） |
| `GET` / `POST` / `PATCH` / `DELETE` | `/api/lists` | 收藏列表的查询、创建、重命名与删除 |
| `POST` / `GET` / `PATCH` / `DELETE` | `/api/lists/:id/groups[/:gid]` | 列表下一级子分组 CRUD |
| `GET` | `/api/worlds?listId=` | 获取世界清单（支持按列表过滤） |
| `POST` | `/api/fetch-preview` | 根据 URL/ID 预览抓取世界情报 |
| `POST` / `PATCH` / `DELETE` | `/api/worlds` | 世界条目创建、编辑（含移动分组/列表）、删除 |
| `POST` | `/api/worlds/import-bulk` | 多行 URL 批量导入 |
| `POST` | `/api/worlds/import-favorites` | 一键导入 VRChat 官方收藏夹 |
| `POST` | `/api/worlds/:id/refresh` | 重新抓取并更新单个世界情报 |
| `GET` / `POST` | `/api/vrchat/status`, `login`, `2fa`, `logout` | VRChat 账号登录状态、2FA 验证与登出 |
| `GET` | `/api/vrchat/favorites` | 拉取当前账号的官方收藏夹分组统计 |
| `GET` | `/api/vrchat/search` | 站内世界搜索（需已登录会话） |

---

## 测试与排查

```bash
# 单元测试：VRChat 启动链路与 URL 拼装
npm run test:launch

# 单元测试：SteamVR 参数识别、退出监听状态机与 manifest 读写
npm run test:steamvr

# 发布前综合校验（构建 + 单测 + 冒烟测试）
node scripts/release-check.cjs

# 安装完整性与环境检查（排查 ELECTRON_RUN_AS_NODE 等问题）
npm run check:installed
```

- **接口冒烟测试**（需先确保服务运行于 `http://127.0.0.1:5182`）：
  ```bash
  node scripts/smoke.mjs
  ```
- **Electron 端到端测试**（会真实拉起窗口并读写剪贴板）：
  ```bash
  npm run build
  node_modules\electron\dist\electron.exe electron/_e2e-capture.cjs
  node_modules\electron\dist\electron.exe electron/_e2e-full.cjs
  ```

---

## 目录结构

```text
ListOfWorld/
├── electron/                 # Electron 主进程（窗口管理、IPC、剪贴板/浏览器捕获、VRChat/SteamVR 联动）
│   ├── main.cjs              # 主进程入口与单实例/生命周期管理
│   ├── preload.cjs           # contextBridge 安全暴露 API
│   ├── ipc.cjs               # IPC 处理器（剪贴板、日志、VRChat/SteamVR）
│   ├── capture.cjs           # 剪贴板与浏览器地址栏捕获调度
│   ├── vrchat-launch.cjs     # 命名管道 / launch.exe / 协议三级投递
│   ├── steamvr.cjs           # SteamVR manifest 注册与 vrserver 退出监听
│   └── uia-url-worker.ps1    # Windows UI Automation 浏览器地址栏只读探测脚本
├── server/                   # Express 后端服务 + 本地 JSON 存储 + VRChat API/爬虫
├── web/                      # React + Vite 前端界面
│   └── src/Select.jsx        # 自绘无障碍下拉选择组件
├── scripts/                  # 开发启动、打包脚本、单测与 E2E/冒烟测试
├── docs/                     # 打包说明与界面截图
├── build/                    # 应用图标等构建资源
└── .github/workflows/        # GitHub Actions 自动构建与双通道发布配置
```

---

## 后续规划

- [ ] **OSC 联动**：直接向 VRChat 推送世界信息或状态
- [ ] **SteamVR 桌面 Overlay**：支持在 VR 头显内直接作为面板呼出选图
- [ ] **交互增强**：VR 手势翻页与语音检索支持
