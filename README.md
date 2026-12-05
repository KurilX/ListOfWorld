# ListOfWorld

一个轻量的本地 VRChat 世界收藏管理网站（Node.js + React）。列表分组、增删改查、按添加日期排序，通过世界链接自动抓取封面 / 描述 / 作者等情报；支持 VRChat 账号登录后站内搜索、官方收藏夹一键导入（按收藏夹映射为子分组）、公私世界区分、批量 URL 导入。

## 快速开始

```bash
npm install
npm run build     # 构建前端到 web/dist
npm start         # http://localhost:5182
npm run dev       # 开发模式（后端热重载 + Vite HMR）
```

## 功能（v1）

- 列表分组与一级子分组：新建 / 重命名 / 删除
- 世界收藏 CRUD：编辑（名称/描述/封面/备注/标签/所在列表与子分组）、移动、删除
- URL 自动抓取情报：官方 API 优先，网页 meta 兜底；支持多行 URL 批量导入
- VRChat 账号登录（含 2FA）：站内搜索世界并一键收藏；官方收藏夹一键导入（worlds1-4 映射为子分组，时间戳还原官方页面顺序）
- 公开/私有世界徽标与过滤
- 排序：最新/最早添加、名称升降序，选择持久化到 localStorage
- 去重：同一世界不可重复收藏（409）
- 存储：本地 data/db.json（原子写入，含会话凭据，已被 gitignore）

## 与 VRChat 的双向联动（0.4）

VRChat 安装时会在注册表注册 `vrchat://` 协议（`HKLM\Software\Classes\vrchat` → `launch.exe "%1"`）。
官网世界详情页的「Open in VRChat」就是让浏览器打开一个 `vrchat://launch?ref=…&id=wrld_xxx` 链接，
由系统交给 launch.exe，后者把游戏拉起来并直接进入该世界的公共实例。本项目管理两端都用到了这个机制：

**① 从本站跳进 VRChat**
- 世界卡片、世界详情、搜索结果详情都有「在 VRChat 中打开」，生成
  `vrchat://launch?ref=listofworld&id=<worldId>`，Electron 走主进程 `shell.openExternal`。
- 浏览器版走 `location.href`，由系统弹出「是否用 VRChat 打开」。

**② 从外部捕获世界（设置 → 自动捕获世界，默认开启）**
- **剪贴板**：复制的文本是一个世界链接/ID（`vrchat.com/world/wrld_…`、`vrch.at/…`、裸 `wrld_…`）时，
  弹窗询问是否导入；批量文本不触发，避免误报。导入弹窗里另有「粘贴剪贴板」按钮（VR 下不用按 Ctrl+V）。
- **浏览器地址栏**：在浏览器里打开 `vrchat.com/home/world/wrld_…` 时同样弹窗询问。
  实现为常驻 PowerShell + UI Automation worker（`electron/uia-url-worker.ps1`），只在浏览器是前台窗口时
  读一次地址栏控件，**只读本机窗口、不上传、不注入浏览器**。
- **落点**：默认跟随「当前正在查看的收藏夹 / 子分组」；也可在设置里固定到某个列表+分组。
- 「捕获后直接导入」可跳过询问；重复的世界自动跳过。

## API 一览

| 方法 | 路径 | 说明 |
|---|---|---|
| GET/PATCH | /api/settings | 设置（目前是 capture 一组：开关 / 落点），PATCH 做局部合并 |
| GET/POST/PATCH/DELETE | /api/lists | 列表 CRUD |
| POST/GET/PATCH/DELETE | /api/lists/:id/groups[/:gid] | 子分组 CRUD |
| GET | /api/worlds?listId= | 世界清单 |
| POST | /api/fetch-preview | 世界情报抓取预览 |
| POST/PATCH/DELETE | /api/worlds | 世界 CRUD |
| POST | /api/worlds/import-bulk | 多行 URL 批量导入 |
| POST | /api/worlds/import-favorites | 官方收藏夹一键导入（按组） |
| POST | /api/worlds/:id/refresh | 重新抓取情报 |
| GET/POST | /api/vrchat/status,login,2fa,logout | VRChat 账号会话 |
| GET | /api/vrchat/favorites | 官方收藏夹分组统计 |
| GET | /api/vrchat/search | 站内搜索（需登录） |

## 测试

服务运行中时执行（19 项断言）：

```bash
node scripts/smoke.mjs
```

Electron 端到端（会真的开窗口、真的读写系统剪贴板，35 项断言）：

```bash
npm run build
node_modules\electron\dist\electron.exe electron/_e2e-capture.cjs
node_modules\electron\dist\electron.exe electron/_e2e-full.cjs
```

## 目录结构

```
server/          Express API + JSON 存储 + VRChat 抓取器/会话
web/             React 前端（Vite root）
web/src/Select.jsx       自绘下拉（替代原生 <select>，见下方说明）
electron/        主进程：内嵌服务、IPC、剪贴板/浏览器捕获
scripts/         dev 双进程启动 / 冒烟测试 / UI 截图
data/db.json     本地数据（gitignore，不入库）
```

### 为什么下拉是自绘的

原生 `<select>` 展开的是一个独立的系统 widget 弹层。在 Electron 里它会受窗口层级、多屏缩放和父容器
`overflow` / `backdrop-filter` 影响，出现过「点了不展开 / 弹层跑到窗口外 / 选项点不中」——这就是
0.3.1 里「加入了默认当前查看收藏夹与子分组之后，导入弹窗的子分组下拉展不开」那个 bug 的成因
（下拉默认值从空变成了具体分组，弹层渲染路径随之变化）。现在统一换成 `web/src/Select.jsx`：
纯 DOM 渲染、portal 到 body、支持键盘操作，且能被自动化测试真实点到。

## v2 排期：VR 显示系统接入

- P1 OSC 推送到 VRChat（约 1 周）
- P2 桌面 overlay
- P3 游戏内 world prefab 直连渲染
- P4 VR 手势翻页 / 语音搜索
