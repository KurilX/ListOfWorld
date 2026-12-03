# 打包说明（多路径 / 一键打包 / Tauri）

## 一、当前支持的产物形态

同一份代码，通过不同命令出不同产物，**不需要改代码**：

| 命令 | 产物 | 说明 |
|---|---|---|
| `npm run package` | NSIS 安装包 + ZIP 便携版 | 默认全部，产物在 `release/dist/` |
| `npm run package:electron` | NSIS 安装包 + ZIP | 输出到 `release/`（沿用旧路径） |
| `npm run package:portable` | 仅 ZIP 便携版 | 解压即用 |
| `npm run package:dir` | 免安装目录 | 最快，用于本地验证 |
| `npm run electron:build:dir` | 免安装目录 | 同上 |

自定义输出目录：

```bash
node scripts/package-all.mjs --out=release/nightly     # 指定输出路径
node scripts/package-all.mjs --target=zip --out=D:/out  # 只出便携版到指定目录
node scripts/package-all.mjs --skip-build               # 复用已有 web/dist
node scripts/package-all.mjs --check                    # 只检查环境
```

## 二、为什么要"多路径"

- **`release/dist/`**：一键打包默认目录，方便区分不同通道（正式版 / 测试版 / 本地验证）
- **`--out`**：CI 或本地想放到别处（比如 `D:/builds`）时不用改配置
- **`--target`**：只出需要的形态，省时间（`dir` 约 30 秒，`nsis + zip` 约 5-10 分钟）

## 三、Tauri 方案（未完成，需环境）

### 现状

Tauri 可以**复用现有前端**（`web/dist` 就是标准静态产物，无需改动），但有两个必须解决的问题：

1. **Rust 工具链未安装**（本机 `cargo` / `rustc` / `cargo-tauri` / MSVC 全部缺失）
2. **后端要选一条路**：

| 方案 | 做法 | 体积 | 工作量 |
|---|---|---|---|
| **A. sidecar** | 把 `server/` 打成单文件 exe（`node --experimental-sea-config` 或 pkg），Tauri 启动它 | ~50 MB | 小，后端代码不改 |
| **B. Rust 重写** | 用 Tauri command 重写 `server/` 的 862 行逻辑 | **5-10 MB** | 大，全部重写 |

### 环境就绪后怎么做

```bash
npm run tauri:check-env    # 检查缺什么
npm install -D @tauri-apps/cli
npx tauri init             # 交互式初始化（frontendDist 填 ../web/dist）
npm run tauri:build
```

### 结论

- **前端不用重写**，`web/dist` 直接给 Tauri 用
- **后端必须二选一**：sidecar（省事但省不了多少体积）或 Rust 重写（体积最省但要重写 862 行）
- 想要 **5-10 MB** 的产物，只能走 B 路线
- 当前 Electron 版本：安装包 108.7 MB / 解包 316 MB

## 四、CI 中的打包

`.github/workflows/release.yml` 目前用 `npx electron-builder --win --publish never`，
产物在 `release/`。若要在 CI 里改用一键脚本，把这一步替换为：

```yaml
- name: Build electron app
  run: node scripts/package-all.mjs --skip-build --out=release
```
