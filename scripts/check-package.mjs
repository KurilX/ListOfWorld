// 核对打包产物内容完整性
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const asar = path.join('release', 'win-unpacked', 'resources', 'app.asar');
if (!fs.existsSync(asar)) {
  console.log('MISS asar 不存在');
  process.exit(1);
}

const out = execSync(`npx asar list "${asar}"`, { encoding: 'utf8' });
// asar list 用反斜杠分隔（Windows）
const entries = new Set(out.split(/\r?\n/).map((l) => l.trim()));
const want = [
  '\\server\\index.js',
  '\\server\\store.js',
  '\\server\\scraper.js',
  '\\server\\vrchat.js',
  '\\electron\\main.cjs',
  '\\package.json'
];
let ok = true;
for (const w of want) {
  const has = entries.has(w);
  console.log((has ? 'OK   ' : 'MISS ') + w.replace(/\\/g, '/'));
  if (!has) ok = false;
}

// 前端资源
const webDist = path.join('release', 'win-unpacked', 'resources', 'web-dist');
if (fs.existsSync(webDist)) {
  const files = fs.readdirSync(webDist, { recursive: true });
  const hasHtml = files.some((f) => String(f).endsWith('index.html'));
  const jsFiles = files.filter((f) => String(f).endsWith('.js'));
  console.log((hasHtml ? 'OK   ' : 'MISS ') + 'web-dist/index.html');
  console.log((jsFiles.length ? 'OK   ' : 'MISS ') + `web-dist JS bundles (${jsFiles.length})`);

  // 前端产物应包含分组与复制按钮关键字
  const bundle = jsFiles.map((f) => fs.readFileSync(path.join(webDist, String(f)), 'utf8')).join('\n');
  const keywords = ['新建分组', '未分组', '世界名已复制', '子分组'];
  for (const k of keywords) {
    console.log((bundle.includes(k) ? 'OK   ' : 'MISS ') + `bundle 含「${k}」`);
  }
} else {
  console.log('MISS web-dist 目录不存在');
  ok = false;
}

console.log(ok ? '\n=== 打包内容完整 ===' : '\n=== 打包内容有缺失 ===');
