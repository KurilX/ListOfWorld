<div align="center">
  <img src="build/icon.png" alt="ListOfWorld Logo" width="88" height="88" />
  <h1>ListOfWorld</h1>
  <p>
    <strong>A lightweight local VRChat world collection manager &amp; quick launcher</strong><br />
    Smart URL capture, in-app VRChat search, official favorites sync, instant world launch &amp; SteamVR lifecycle integration
  </p>

  <p>
    <a href="README.md">简体中文</a> ·
    <strong>English</strong> ·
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

## Table of Contents

- [Key Features](#key-features)
- [Screenshots](#screenshots)
- [Architecture &amp; Mechanisms](#architecture--mechanisms)
- [Quick Start](#quick-start)
- [API Reference](#api-reference)
- [Testing &amp; Troubleshooting](#testing--troubleshooting)
- [Project Structure](#project-structure)
- [Roadmap](#roadmap)

---

## Key Features

### 1. Collection & Metadata Management
- **Two-Level Organization**: Create, rename, and delete custom **Lists** and **Subgroups**, or browse everything in the unified "All Collections" view.
- **Automatic World Info Fetching**: Paste `vrchat.com/world/wrld_...`, `vrch.at/...`, or a bare `wrld_...` ID to fetch cover art, title, author, capacity, tags, and release status via the official VRChat API (with HTML meta fallback).
- **Bulk Import & Deduplication**: Import multiple world URLs line by line; duplicate entries are automatically rejected (`409`) or skipped; refresh metadata anytime with one click.
- **Search, Filter & Sort**: Real-time filtering by name, description, notes, or tags, Public/Private visibility filtering, and persistent sorting by date added or name.

### 2. VRChat Account & Official Favorites Sync
- **Account Authentication (with 2FA)**: Sign in with your VRChat credentials including Email / TOTP two-factor authentication. Session data stays strictly local.
- **In-App VRChat Search**: Search worlds directly inside the app with infinite scrolling and one-click saving to a chosen list/subgroup.
- **One-Click Official Favorites Import**: Pull your official VRChat favorite folders (`worlds1`–`worlds4`), map them into matching subgroups, and preserve their original ordering.

### 3. Game Integration & Smart Capture (Desktop)
- **Instant In-Game Launch**: Clicking "Open in VRChat" delivers `vrchat://launch` links directly to a running VRChat client via the `\\.\pipe\VRChatURLLaunchPipe` named pipe (avoiding cold starts), falling back to `launch.exe + attach=1` and the OS `vrchat://` protocol handler if needed.
- **Clipboard Capture**: Detects copied single world URLs/IDs and prompts to import (ignoring multi-line bulk text to prevent false positives). Includes a built-in "Paste from Clipboard" button for VR users without easy `Ctrl+V` access.
- **Browser Address Bar Capture**: Detects `vrchat.com/home/world/...` or `/home/launch?...` in your active browser via a local PowerShell + UI Automation worker (`electron/uia-url-worker.ps1`). **Read-only on local windows — no browser injection and no data uploads.**
- **Flexible Import Targets**: Defaults to your currently viewed list/subgroup, or can be pinned to a fixed target with optional silent auto-import.

### 4. SteamVR Lifecycle Integration (`v0.4.4+`)
- **Launch with SteamVR**: Toggle on in **Settings → SteamVR Integration** to write `ListOfWorld.vrmanifest` and register it with SteamVR (`appconfig.json` & `vrappconfig`), making ListOfWorld manageable directly inside SteamVR's Startup/Shutdown overlay settings.
- **Auto-Close with SteamVR**: When started by SteamVR (`--close-with-steamvr`), the main process monitors `vrserver.exe` via a fault-tolerant state machine and gracefully quits once SteamVR exits. Normal standalone desktop launches remain unaffected.

### 5. Local Storage & Diagnostics
- **Atomic Local JSON Storage**: Persists data locally (`userData/data/db.json` in packaged desktop builds, `data/db.json` in dev/web mode) using atomic `tmp + rename` writes and automatic schema/reference healing. Packaged Electron and Tauri builds share the same data directory (`%APPDATA%/vrchat-world-collection/data`) and use a cross-process lock so only one version runs at a time.
- **Operation Log Panel**: Built-in log viewer and `.jsonl` log export (packaged builds prioritize non-system drives or the app installation `logs/` directory).

---

## Screenshots

<table>
  <tr>
    <td width="50%">
      <img src="docs/screenshot-main.png" alt="Main Collection View" />
      <p align="center"><sub>Main View: Lists, cover cards, tags, and visibility badges</sub></p>
    </td>
    <td width="50%">
      <img src="docs/screenshot-detail-fixed.png" alt="World Detail Modal" />
      <p align="center"><sub>World Detail: Fixed cover banner, full description, tags &amp; quick launch</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/screenshot-search.png" alt="VRChat World Search" />
      <p align="center"><sub>In-App Search: Query VRChat worlds and save to any target list</sub></p>
    </td>
    <td width="50%">
      <img src="docs/screenshot-favimport.png" alt="Official Favorites Import" />
      <p align="center"><sub>Official Favorites Sync: Group-mapped import from VRChat folders</sub></p>
    </td>
  </tr>
</table>

---

## Architecture & Mechanisms

### Two-Way VRChat Integration
1. **Outbound Launch (`electron/vrchat-launch.cjs`)**: Attempts named-pipe delivery (`\\.\pipe\VRChatURLLaunchPipe`) with `attach=1` first so running VRChat instances receive the world invite directly; falls back to `VRChat\launch.exe` (resolved via Registry / common paths), then the OS `vrchat://` handler.
2. **Inbound Capture (`electron/capture.cjs`)**: Coordinates clipboard polling and the Windows UIA browser worker in the Electron main process, with world-ID deduplication to prevent repeated prompts.

### Custom `<Select>` Component (`web/src/Select.jsx`)
Native `<select>` elements spawn OS-level popup widgets that can clip, misalign, or fail to open inside Electron windows under multi-DPI scaling or `overflow` / `backdrop-filter` containers. `web/src/Select.jsx` renders a pure-DOM dropdown portaled to `document.body` with full keyboard and automated-test support.

---

## Quick Start

### Option 1: Desktop Release (Recommended)
Download the latest installer (`*Setup*.exe`) or portable archive (`*-win*.zip`) from [GitHub Releases](https://github.com/KurilX/ListOfWorld/releases).

### Option 2: Run from Source
Requires **Node.js >= 18** (desktop capture & SteamVR features require Windows 10/11).

```bash
# 1. Clone and install dependencies
git clone https://github.com/KurilX/ListOfWorld.git
cd ListOfWorld
npm install

# 2. Start development mode (Express auto-reload + Vite HMR)
npm run dev

# 3. Launch Electron desktop dev window
npm run electron:dev
```

### Option 3: Production Build & Packaging
See [docs/PACKAGING.md](docs/PACKAGING.md) for full packaging options.

```bash
npm run build        # Build frontend assets into web/dist
npm start            # Start Express server (default http://localhost:5182)
npm run package      # Build Windows NSIS installer and portable ZIP
```

---

## API Reference

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` / `PATCH` | `/api/settings` | Read or merge settings (`capture` toggles/target, `steamvr` options) |
| `GET` / `POST` / `PATCH` / `DELETE` | `/api/lists` | CRUD for collection lists |
| `POST` / `GET` / `PATCH` / `DELETE` | `/api/lists/:id/groups[/:gid]` | CRUD for subgroups under a list |
| `GET` | `/api/worlds?listId=` | List saved worlds (optionally filtered by list) |
| `POST` | `/api/fetch-preview` | Fetch world metadata preview by URL or ID |
| `POST` / `PATCH` / `DELETE` | `/api/worlds` | Create, update/move, or delete saved worlds |
| `POST` | `/api/worlds/import-bulk` | Bulk import worlds from multi-line URLs |
| `POST` | `/api/worlds/import-favorites` | Sync official VRChat favorite folders |
| `POST` | `/api/worlds/:id/refresh` | Re-fetch metadata for an existing world |
| `GET` / `POST` | `/api/vrchat/status`, `login`, `2fa`, `logout` | VRChat session status, login, 2FA verification & logout |
| `GET` | `/api/vrchat/favorites` | Fetch official favorite folder summary |
| `GET` | `/api/vrchat/search` | Search VRChat worlds (authenticated session required) |

---

## Testing & Troubleshooting

```bash
# Unit tests: VRChat launch URLs & pipe fallback chain
npm run test:launch

# Unit tests: SteamVR CLI flags, exit watcher state machine & manifest I/O
npm run test:steamvr

# Pre-release verification (build + unit tests + smoke test)
node scripts/release-check.cjs

# Installed package & environment check (detects leftover ELECTRON_RUN_AS_NODE, etc.)
npm run check:installed
```

- **API Smoke Test** (requires server running at `http://127.0.0.1:5182`):
  ```bash
  node scripts/smoke.mjs
  ```
- **Electron E2E Tests** (opens live windows and reads/writes system clipboard):
  ```bash
  npm run build
  node_modules\electron\dist\electron.exe electron/_e2e-capture.cjs
  node_modules\electron\dist\electron.exe electron/_e2e-full.cjs
  ```

---

## Project Structure

```text
ListOfWorld/
├── electron/                 # Electron main process (window, IPC, capture, VRChat & SteamVR)
│   ├── main.cjs              # Entry point, single-instance lock & lifecycle management
│   ├── preload.cjs           # contextBridge API exposure
│   ├── ipc.cjs               # IPC handlers (clipboard, logs, VRChat, SteamVR)
│   ├── capture.cjs           # Clipboard & browser URL capture manager
│   ├── vrchat-launch.cjs     # Named pipe / launch.exe / protocol launcher
│   ├── steamvr.cjs           # SteamVR manifest registration & vrserver watcher
│   └── uia-url-worker.ps1    # Read-only Windows UI Automation address-bar worker
├── server/                   # Express API server, atomic JSON store & VRChat client
├── web/                      # React + Vite frontend
│   └── src/Select.jsx        # Custom accessible portal dropdown component
├── scripts/                  # Dev runner, packaging scripts, unit & smoke/E2E tests
├── docs/                     # Packaging guide & UI screenshots
├── build/                    # App icons and build assets
└── .github/workflows/        # GitHub Actions CI & release workflows
```

---

## Roadmap

- [ ] **OSC Integration**: Push world metadata/status directly to VRChat via OSC
- [ ] **SteamVR Dashboard Overlay**: Native in-headset overlay panel for browsing collections
- [ ] **VR Ergonomics**: Gesture pagination and voice search support
