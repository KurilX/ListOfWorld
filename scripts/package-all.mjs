// 一键打包：按参数选择产物形态，产物统一输出到 release/<通道>/
// 用法：
//   node scripts/package-all.mjs               # 全部：nsis 安装包 + zip 便携版
//   node scripts/package-all.mjs --target=nsis  # 只出安装包
//   node scripts/package-all.mjs --target=zip   # 只出便携版
//   node scripts/package-all.mjs --target=dir   # 只出免安装目录（最快，用于验证）
//   node scripts/package-all.mjs --out=release/custom  # 自定义输出目录
//   node scripts/package-all.mjs --skip-build   # 跳过前端构建（复用已有 web/dist）
//   node scripts/package-all.mjs --check        # 只检查环境，不打包
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const getArg = (name, fallback) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.split('=').slice(1).join('=') : fallback;
};
const hasFlag = (name) => args.includes(`--${name}`);

const target = getArg('target', 'all');
const outDir = getArg('out', path.join('release', 'dist'));
const skipBuild = hasFlag('skip-build');
const checkOnly = hasFlag('check');

const TARGETS = {
  all: ['nsis', 'zip'],
  nsis: ['nsis'],
  zip: ['zip'],
  dir: ['dir']
};

if (!TARGETS[target]) {
  console.error(`❌ 未知 target: ${target}，可选: ${Object.keys(TARGETS).join(' / ')}`);
  process.exit(1);
}

function run(cmd, label) {
  console.log(`\n▶ ${label}\n  ${cmd}`);
  execSync(cmd, { stdio: 'inherit' });
}

function fail(msg) {
  console.error(`❌ ${msg}`);
  process.exit(1);
}

// ---------- 环境检查 ----------
console.log('=== 打包环境检查 ===');
const nodeMajor = Number(process.versions.node.split('.')[0]);
console.log(`node        : ${process.version}`);
if (nodeMajor < 18) fail('需要 Node.js >= 18');

const hasElectron = fs.existsSync('node_modules/electron');
const hasBuilder = fs.existsSync('node_modules/electron-builder');
console.log(`electron    : ${hasElectron ? '✅' : '❌ 未安装'}`);
console.log(`build 工具  : ${hasBuilder ? '✅' : '❌ 未安装'}`);
if (!hasElectron || !hasBuilder) {
  fail('请先执行 npm install（或 npm approve-scripts electron 允许下载二进制）');
}

const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
console.log(`版本        : ${pkg.version}`);
console.log(`产物目标    : ${target} → ${TARGETS[target].join(', ')}`);
console.log(`输出目录    : ${outDir}`);

if (checkOnly) {
  console.log('\n✅ 环境检查通过（--check 模式，未执行打包）');
  process.exit(0);
}

// ---------- 前端构建 ----------
if (!skipBuild) {
  run('npm run build', '构建前端');
} else {
  if (!fs.existsSync('web/dist/index.html')) fail('--skip-build 但 web/dist 不存在');
  console.log('\n⏭ 跳过前端构建（复用 web/dist）');
}

// ---------- electron-builder 打包 ----------
// target=dir 时 electron-builder 不支持 --config.directories.output 与 --dir 同时用自定义目录，
// 因此统一用 --config.directories.output 覆盖输出路径。
const targets = TARGETS[target];
const targetArg = target === 'dir' ? '--dir' : `--win ${targets.join(' ')}`;
const cmd = `npx electron-builder ${targetArg} --publish never --config.directories.output="${outDir}"`;

fs.mkdirSync(outDir, { recursive: true });
run(cmd, `electron-builder 打包（${target}）`);

// ---------- 汇总产物 ----------
console.log('\n=== 打包产物 ===');
function listFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return listFiles(full);
    return [full];
  });
}
const files = listFiles(outDir)
  .filter((f) => /\.(exe|zip|yml|blockmap)$/i.test(f))
  .map((f) => ({
    path: f,
    mb: (fs.statSync(f).size / 1024 / 1024).toFixed(1)
  }))
  .sort((a, b) => Number(b.mb) - Number(a.mb));

if (files.length === 0) {
  console.warn('⚠ 未找到产物文件');
} else {
  let total = 0;
  for (const f of files) {
    total += Number(f.mb);
    console.log(`  ${f.mb.padStart(6)} MB  ${f.path}`);
  }
  console.log(`  ------  合计 ${total.toFixed(1)} MB`);
}
console.log('\n✅ 打包完成');
