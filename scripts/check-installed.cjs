#!/usr/bin/env node
// 安装/启动排查小工具：确认桌面版装的是哪个版本、asar 里是否含最新代码、当前是否在跑。
//
// 用法：
//   node scripts/check-installed.cjs
//
// 背景：本仓库的自动化测试会临时设置 ELECTRON_RUN_AS_NODE=1。
//   如果这个变量残留在你的 shell 里，直接双击/启动打包好的 exe 会立刻退出
//   （Electron 会以纯 Node 模式运行，报 "bad option" 或退出码 9）。
//   本脚本会顺便检查并提示。
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ASAR = 'F:\\soft\\新建文件夹 (2)\\ListOfWorld\\resources\\app.asar';
const EXE = 'F:\\soft\\新建文件夹 (2)\\ListOfWorld\\ListOfWorld.exe';
const repoRoot = path.join(__dirname, '..');

function log(label, value) {
  console.log(`${label.padEnd(28)} ${value}`);
}

console.log('=== 环境检查 ===');
const envNode = process.env.ELECTRON_RUN_AS_NODE;
log('ELECTRON_RUN_AS_NODE', envNode ? `${envNode}  <-- 会让 exe 立即退出，请清掉` : '(未设置，正常)');

console.log('\n=== 安装位置 ===');
if (!fs.existsSync(EXE)) {
  console.log(`未找到：${EXE}`);
  process.exit(1);
}
const vi = execFileSync('powershell', [
  '-NoProfile', '-Command',
  `(Get-Item '${EXE}').VersionInfo.ProductVersion`
], { encoding: 'utf8' }).trim();
log('exe ProductVersion', vi);

console.log('\n=== asar 内容 ===');
if (!fs.existsSync(ASAR)) {
  console.log(`未找到：${ASAR}`);
  process.exit(1);
}
const asar = require('@electron/asar');
const files = asar.listPackage(ASAR).map((f) => f.replace(/\\/g, '/'));
log('asar 条目数', files.length);

const must = [
  'electron/main.cjs',
  'electron/preload.cjs',
  'electron/ipc.cjs',
  'electron/capture.cjs',
  'electron/vrchat-launch.cjs',
  'electron/steamvr.cjs',
  'electron/uia-url-worker.ps1',
  'server/index.js',
  'server/vrchat.js'
];
let missing = 0;
for (const m of must) {
  const has = files.includes('/' + m);
  if (!has) missing += 1;
  console.log(`  ${has ? 'OK  ' : 'MISS'} ${m}`);
}

console.log('\n=== 关键修复是否在包里 ===');
const cap = asar.extractFile(ASAR, 'electron/capture.cjs').toString('utf8');
log('/home/launch 解析', cap.includes('/home/launch') ? 'OK' : 'MISS');
log('WARM 协议处理', cap.includes("startsWith('WARM')") ? 'OK' : 'MISS');
log('世界去重', cap.includes('seenBrowserIds') ? 'OK' : 'MISS');

const workerBuf = asar.extractFile(ASAR, 'electron/uia-url-worker.ps1');
const worker = workerBuf.toString('utf8');
log('扫描全部浏览器窗口', worker.includes('Get-BrowserWindows') ? 'OK' : 'MISS');
log('按窗口句柄缓存', worker.includes('ToInt64()') ? 'OK' : 'MISS');
log('warm 静默', worker.includes('WARM|done') ? 'OK' : 'MISS');

console.log('\n=== 与仓库源码是否一致 ===');
for (const rel of ['electron/capture.cjs', 'electron/uia-url-worker.ps1', 'electron/vrchat-launch.cjs']) {
  const inAsar = asar.extractFile(ASAR, rel);
  const inRepo = fs.readFileSync(path.join(repoRoot, rel));
  log(rel, inAsar.equals(inRepo) ? 'identical' : 'DIFFERENT <-- 装的和源码对不上');
}

console.log('\n=== 进程状态 ===');
try {
  const out = execFileSync('powershell', [
    '-NoProfile', '-Command',
    "Get-Process ListOfWorld -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id"
  ], { encoding: 'utf8' }).trim();
  log('运行中的 ListOfWorld', out ? out.split(/\r?\n/).join(', ') : '(未运行)');
} catch {
  log('运行中的 ListOfWorld', '(查询失败)');
}

console.log(`\n结论：${missing === 0 ? '安装完整' : `${missing} 个文件缺失`}`);
process.exit(missing === 0 ? 0 : 1);
