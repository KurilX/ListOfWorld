// 检查打包后的 asar 里是否包含必要文件
const path = require('node:path');
const asar = require('@electron/asar');

const asarPath = path.join(__dirname, '..', 'release', 'launchtest', 'win-unpacked', 'resources', 'app.asar');
const list = asar.listPackage(asarPath);

console.log('asar 内 electron/ 文件:');
list.filter((f) => f.startsWith('\\electron') || f.startsWith('/electron')).forEach((f) => console.log('  ', f));

const need = ['vrchat-launch.cjs', 'ipc.cjs', 'preload.cjs', 'main.cjs'];
console.log('\n必需文件检查:');
for (const n of need) {
  const found = list.some((f) => f.endsWith(n));
  console.log(`  ${found ? '[OK]' : '[FAIL]'} ${n}`);
}

const hasServer = list.some((f) => /server[\\/]index\.js$/.test(f));
console.log(`  ${hasServer ? '[OK]' : '[FAIL]'} server/index.js`);
