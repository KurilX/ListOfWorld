// 一键构建/打包 Tauri 版本（不影响现有 Electron 产物）
// 用法：
//   node tauri-app/scripts/build.mjs               # 构建前端 + Tauri release 打包（如未装 tauri-cli 则回退为 cargo build --release + 便携目录）
//   node tauri-app/scripts/build.mjs --skip-web    # 复用已有 web/dist
//   node tauri-app/scripts/build.mjs --check       # 仅检查环境
//   node tauri-app/scripts/build.mjs --portable    # 输出免安装便携目录 release/tauri-portable
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const tauriDir = path.resolve(__dirname, '..');
const rootDir = path.resolve(tauriDir, '..');
const args = process.argv.slice(2);
const skipWeb = args.includes('--skip-web');
const checkOnly = args.includes('--check');
const portableOnly = args.includes('--portable');

function has(cmd) {
  try {
    execSync(cmd, { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

function run(cmd, cwd, label) {
  console.log(`\n▶ ${label}\n  ${cmd}`);
  execSync(cmd, { cwd, stdio: 'inherit' });
}

console.log('=== Tauri 版本打包环境检查 ===');
const hasCargo = has('cargo --version');
const hasTauriCli = has('cargo tauri --version');
const hasNode = Number(process.versions.node.split('.')[0]) >= 18;
console.log(`node        : ${process.version} ${hasNode ? '✅' : '❌'}`);
console.log(`cargo       : ${hasCargo ? '✅' : '❌ 未安装'}`);
console.log(`cargo tauri : ${hasTauriCli ? '✅' : '⚠ 未安装（将使用便携模式 cargo build --release）'}`);

if (!hasCargo || !hasNode) {
  console.error('❌ 缺少必要工具（需要 Node.js 18+ 和 Rust/Cargo）');
  process.exit(1);
}

if (checkOnly) {
  console.log('\n✅ 检查完成（--check 模式）');
  process.exit(0);
}

// 1) 构建前端（复用根项目 Vite 构建）
const webDist = path.join(rootDir, 'web', 'dist');
if (!skipWeb || !fs.existsSync(path.join(webDist, 'index.html'))) {
  run('npm run build', rootDir, '构建前端 (web/dist)');
} else {
  console.log('\n⏭ 复用已有 web/dist');
}

// 2) 打包
const outDir = path.join(rootDir, 'release', 'tauri-portable');
if (hasTauriCli && !portableOnly) {
  run('cargo tauri build', tauriDir, 'Tauri NSIS 安装包构建');
  const bundleDir = path.join(tauriDir, 'target', 'release', 'bundle');
  console.log(`\n✅ 安装包已输出到: ${bundleDir}`);
} else {
  run('cargo build --release', tauriDir, '构建 Rust release 可执行文件');
  const exeSrc = path.join(tauriDir, 'target', 'release', 'listofworld.exe');
  if (!fs.existsSync(exeSrc)) {
    console.error(`❌ 未找到产物: ${exeSrc}`);
    process.exit(1);
  }
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  fs.copyFileSync(exeSrc, path.join(outDir, 'ListOfWorld.exe'));
  fs.cpSync(webDist, path.join(outDir, 'web-dist'), { recursive: true });
  const sizeMb = (fs.statSync(exeSrc).size / 1024 / 1024).toFixed(2);
  console.log(`\n✅ 便携版已输出到: ${outDir}`);
  console.log(`   ListOfWorld.exe: ${sizeMb} MB`);
}
