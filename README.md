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

## API 一览

| 方法 | 路径 | 说明 |
|---|---|---|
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

## 目录结构

```
server/          Express API + JSON 存储 + VRChat 抓取器/会话
web/             React 前端（Vite root）
scripts/         dev 双进程启动 / 冒烟测试 / UI 截图
data/db.json     本地数据（gitignore，不入库）
```

## v2 排期：VR 显示系统接入

- P1 OSC 推送到 VRChat（约 1 周）
- P2 桌面 overlay
- P3 游戏内 world prefab 直连渲染
- P4 VR 手势翻页 / 语音搜索
