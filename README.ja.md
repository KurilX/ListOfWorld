<div align="center">
  <img src="build/icon.png" alt="ListOfWorld Logo" width="88" height="88" />
  <h1>ListOfWorld · 世界蔵書館</h1>
  <p>
    <strong>VRChat プレイヤー向けの軽量なローカルワールドコレクション管理・クイック起動ツール</strong><br />
    スマートURLキャプチャ・アプリ内検索・公式お気に入り同期・ワンクリック起動・SteamVR連動終了に対応
  </p>

  <p>
    <a href="README.md">简体中文</a> ·
    <a href="README.en.md">English</a> ·
    <strong>日本語</strong>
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

## 目次

- [主な機能](#主な機能)
- [スクリーンショット](#スクリーンショット)
- [仕組みと技術詳細](#仕組みと技術詳細)
- [クイックスタート](#クイックスタート)
- [API 一覧](#api-一覧)
- [テスト・トラブルシューティング](#テストトラブルシューティング)
- [ディレクトリ構成](#ディレクトリ構成)
- [ロードマップ](#ロードマップ)

---

## 主な機能

### 1. コレクション管理とワールド情報取得
- **2階層整理**：カスタム**リスト**と**サブグループ**の作成・名前変更・削除に対応。「すべてのお気に入り」ビューでの横断検索も可能です。
- **ワールド情報の自動取得**：`vrchat.com/world/wrld_...`、`vrch.at/...`、またはワールド ID（`wrld_...`）を入力すると、VRChat 公式 API（フォールバック時は Web meta）からサムネイル・ワールド名・作者・定員・タグ・公開状態を自動取得します。
- **一括インポート＆重複防止**：複数行の URL 一括インポートに対応。重複登録は自動ブロック（`409`）またはスキップされ、いつでも最新情報へ再取得できます。
- **検索・フィルター・並び替え**：名前 / 説明 / メモ / タグでの絞り込み、Public / Private フィルター、追加日時・名前順のソート（設定保持）に対応。

### 2. VRChat アカウント連携・公式お気に入り同期
- **アカウントログイン（2FA 対応）**：メール / TOTP の二段階認証に対応。セッション情報はローカルにのみ保存されます。
- **アプリ内ワールド検索**：ログイン後、アプリ内から直接 VRChat ワールドを検索（無限スクロール対応）し、保存先リスト・サブグループを選んでワンクリック保存できます。
- **公式お気に入り一括取り込み**：公式お気に入りフォルダ（`worlds1`〜`worlds4`）を取得し、同名サブグループへ元の並び順を保ったまま一括インポートします。

### 3. VRChat 起動連携・スマートキャプチャ（デスクトップ版）
- **起動中クライアントへ直接送信**：「VRChat で開く」をクリックすると、まず名前付きパイプ `\\.\pipe\VRChatURLLaunchPipe` 経由で稼働中の VRChat にワールドリンクを直接送信します（コールドスタートを回避）。失敗時は `launch.exe + attach=1`、最終的に OS の `vrchat://` プロトコルへフォールバックします。
- **クリップボード自動キャプチャ**：単一のワールド URL / ID をコピーするとインポート確認ポップアップを表示します（複数行テキストの誤検知を防止）。VR 内で `Ctrl+V` が押しづらい場面向けに「クリップボードから貼り付け」ボタンも搭載しています。
- **ブラウザアドレスバー監視**：アクティブなブラウザで `vrchat.com/home/world/...` 等を開くと自動で検出します。`PowerShell + UI Automation`（`electron/uia-url-worker.ps1`）による**ローカル読み取り専用**で動作し、ブラウザへのコード注入や外部送信は一切行いません。
- **保存先の柔軟な指定**：デフォルトは「現在表示中のリスト / サブグループ」へ保存。設定から固定保存先の指定や、確認ダイアログなしの自動インポートも選択できます。

### 4. SteamVR 連動機能（`v0.4.4+`）
- **SteamVR 起動時に自動起動**：**設定 → SteamVR 連動** からワンクリックで有効化できます。`ListOfWorld.vrmanifest` を生成し、SteamVR の `appconfig.json` / `vrappconfig` に登録します（SteamVR 設定 → スタートアップ/シャットダウンからも管理可能）。
- **SteamVR 終了時に自動終了**：SteamVR 経由で起動された場合（`--close-with-steamvr`）、メインプロセスが `vrserver.exe` の状態を監視し、SteamVR 終了後にウィンドウとローカルサーバーを安全に終了します。通常のデスクトップ手動起動には影響しません。

### 5. ローカル保存とログ診断
- **アトミックなローカル JSON 保存**：データはローカル JSON（デスクトップ版は `userData/data/db.json`、開発/Web 版は `data/db.json`）に `tmp + rename` で安全に書き込まれ、起動時の整合性チェックも備えています。パッケージ版の Electron と Tauri は同じデータディレクトリ（`%APPDATA%/vrchat-world-collection/data`）を共有し、クロスプロセスロックにより同時に 1 つのバージョンだけが起動できます。
- **操作ログパネル**：アプリ内でのログ閲覧および `.jsonl` ログ出力に対応（デスクトップ版は非システムドライブまたはインストール先の `logs/` を優先利用）。

---

## スクリーンショット

<table>
  <tr>
    <td width="50%">
      <img src="docs/screenshot-main.png" alt="メイン画面" />
      <p align="center"><sub>メイン画面：リスト・カバー画像付きカード・タグ・公開状態バッジ</sub></p>
    </td>
    <td width="50%">
      <img src="docs/screenshot-detail-fixed.png" alt="ワールド詳細モーダル" />
      <p align="center"><sub>ワールド詳細：固定カバー表示・全文説明・タグ・クイック起動</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/screenshot-search.png" alt="アプリ内 VRChat 検索" />
      <p align="center"><sub>アプリ内検索：VRChat ワールドを検索して保存先を選びワンクリック登録</sub></p>
    </td>
    <td width="50%">
      <img src="docs/screenshot-favimport.png" alt="公式お気に入りインポート" />
      <p align="center"><sub>公式お気に入り同期：グループ構成を保ったまま一括インポート</sub></p>
    </td>
  </tr>
</table>

---

## 仕組みと技術詳細

### VRChat との双方向連携
1. **VRChat への送信（`electron/vrchat-launch.cjs`）**：まず名前付きパイプ `\\.\pipe\VRChatURLLaunchPipe` に `attach=1` 付きの `vrchat://launch` URL を書き込み、起動中の VRChat に直接渡します。失敗時はレジストリ等から検出した `VRChat\launch.exe`、さらに OS プロトコルハンドラへ順次フォールバックします。
2. **外部からの取り込み（`electron/capture.cjs`）**：Electron メインプロセス側でクリップボード監視と Windows UIA ワーカーを統合制御し、ワールド ID ごとの重複抑止キャッシュにより連続ポップアップを防ぎます。

### カスタム `<Select>` コンポーネント（`web/src/Select.jsx`）
ネイティブの `<select>` は OS 側の独立ウィンドウとして描画されるため、Electron 環境ではマルチディスプレイの DPI スケーリングや親要素の `overflow` / `backdrop-filter` の影響で開かない・位置ズレする不具合が起きやすくなります。これを防ぐため、`web/src/Select.jsx` では `document.body` へポータル描画する純粋な DOM ドロップダウン（キーボード操作・E2E テスト対応）を採用しています。

---

## クイックスタート

### 方法 1：デスクトップ版をインストール（推奨）
[GitHub Releases](https://github.com/KurilX/ListOfWorld/releases) からインストーラー（`*Setup*.exe`）またはポータブル版（`*-win*.zip`）をダウンロードしてご利用ください。

### 方法 2：ソースコードから実行・開発
動作要件：**Node.js >= 18**（デスクトップキャプチャ・SteamVR 連動機能は Windows 10/11 対応）。

```bash
# 1. リポジトリ取得と依存パッケージのインストール
git clone https://github.com/KurilX/ListOfWorld.git
cd ListOfWorld
npm install

# 2. 開発モード起動（バックエンド自動リロード + Vite HMR）
npm run dev

# 3. Electron デスクトップ開発ウィンドウ起動
npm run electron:dev
```

### 方法 3：本番ビルド・パッケージング
詳細なオプションは [docs/PACKAGING.md](docs/PACKAGING.md) を参照してください。

```bash
npm run build        # フロントエンドを web/dist へビルド
npm start            # Express サーバー起動 (既定: http://localhost:5182)
npm run package      # Windows NSIS インストーラー + ZIP ポータブル版を生成
```

---

## API 一覧

| メソッド | エンドポイント | 説明 |
| :--- | :--- | :--- |
| `GET` / `PATCH` | `/api/settings` | 設定の取得・部分更新（`capture` キャプチャ設定、`steamvr` 連動設定） |
| `GET` / `POST` / `PATCH` / `DELETE` | `/api/lists` | コレクションリストの CRUD |
| `POST` / `GET` / `PATCH` / `DELETE` | `/api/lists/:id/groups[/:gid]` | リスト配下サブグループの CRUD |
| `GET` | `/api/worlds?listId=` | ワールド一覧の取得（リスト指定可） |
| `POST` | `/api/fetch-preview` | URL / ID からワールド情報のプレビュー取得 |
| `POST` / `PATCH` / `DELETE` | `/api/worlds` | ワールドの追加・編集（移動含む）・削除 |
| `POST` | `/api/worlds/import-bulk` | 複数行 URL からの一括インポート |
| `POST` | `/api/worlds/import-favorites` | VRChat 公式お気に入りの一括同期 |
| `POST` | `/api/worlds/:id/refresh` | 登録済みワールド情報の再取得 |
| `GET` / `POST` | `/api/vrchat/status`, `login`, `2fa`, `logout` | VRChat セッション状態・ログイン・2FA 認証・ログアウト |
| `GET` | `/api/vrchat/favorites` | 公式お気に入りフォルダ統計の取得 |
| `GET` | `/api/vrchat/search` | アプリ内ワールド検索（要ログイン） |

---

## テスト・トラブルシューティング

```bash
# ユニットテスト：VRChat 起動 URL 生成・パイプフォールバック
npm run test:launch

# ユニットテスト：SteamVR 引数判定・終了監視ステートマシン・manifest 読み書き
npm run test:steamvr

# リリース前総合チェック（ビルド + 単体テスト + スモークテスト）
node scripts/release-check.cjs

# インストール済み環境チェック（ELECTRON_RUN_AS_NODE 残留などの診断）
npm run check:installed
```

- **API スモークテスト**（事前に `http://127.0.0.1:5182` でサーバー起動が必要）：
  ```bash
  node scripts/smoke.mjs
  ```
- **Electron E2E テスト**（実際にウィンドウを開きクリップボードを読み書きします）：
  ```bash
  npm run build
  node_modules\electron\dist\electron.exe electron/_e2e-capture.cjs
  node_modules\electron\dist\electron.exe electron/_e2e-full.cjs
  ```

---

## ディレクトリ構成

```text
ListOfWorld/
├── electron/                 # Electron メインプロセス（ウィンドウ・IPC・キャプチャ・VRChat/SteamVR 連動）
│   ├── main.cjs              # エントリポイント、多重起動防止・ライフサイクル管理
│   ├── preload.cjs           # contextBridge による安全な API 公開
│   ├── ipc.cjs               # IPC ハンドラ（クリップボード・ログ・VRChat・SteamVR）
│   ├── capture.cjs           # クリップボード＆ブラウザ URL キャプチャ制御
│   ├── vrchat-launch.cjs     # 名前付きパイプ / launch.exe / プロトコル起動制御
│   ├── steamvr.cjs           # SteamVR manifest 登録＆vrserver 終了監視
│   └── uia-url-worker.ps1    # Windows UI Automation ブラウザ URL 読み取り専用ワーカー
├── server/                   # Express API サーバー、JSON 永続化、VRChat クライアント
├── web/                      # React + Vite フロントエンド
│   └── src/Select.jsx        # カスタムドロップダウンコンポーネント
├── scripts/                  # 開発起動・パッケージング・単体/スモーク/E2E テスト
├── docs/                     # パッケージング手順・スクリーンショット
├── build/                    # アプリアイコン等のビルド素材
└── .github/workflows/        # GitHub Actions 自動ビルド＆リリース設定
```

---

## ロードマップ

- [ ] **OSC 連携**：VRChat へワールド情報やステータスを OSC 送信
- [ ] **SteamVR ダッシュボードオーバーレイ**：VR 内で直接開けるオーバーレイパネル対応
- [ ] **VR 操作強化**：ハンドジェスチャーでのページ送り・音声検索対応
