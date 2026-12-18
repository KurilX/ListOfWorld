// 发布前快速验证：构建 + 单测 + 服务端接口
const { execSync } = require('node:child_process');
const path = require('node:path');

const root = path.join(__dirname, '..');
const run = (cmd, opts = {}) => {
  console.log(`\n$ ${cmd}`);
  try {
    const out = execSync(cmd, { cwd: root, encoding: 'utf8', stdio: 'pipe', timeout: 300000, ...opts });
    return { ok: true, out };
  } catch (e) {
    return { ok: false, out: e.stdout + e.stderr };
  }
};

let pass = 0, fail = 0;
const check = (name, r) => {
  if (r.ok) { pass++; console.log(`[OK] ${name}`); }
  else { fail++; console.log(`[FAIL] ${name}\n${r.out.slice(-500)}`); }
};

console.log('=== 1. 构建 ===');
check('npm run build', run('npm run build'));

console.log('\n=== 2. launch 单测 ===');
check('node scripts/test-launch.cjs', run('node scripts/test-launch.cjs'));

console.log('\n=== 3. steamvr 单测 ===');
check('node scripts/test-steamvr.cjs', run('node scripts/test-steamvr.cjs'));

console.log('\n=== 4. smoke 回归 ===');
check('node scripts/smoke.mjs', run('node scripts/smoke.mjs'));

console.log(`\n=== 发布验证: ${pass} 通过 / ${fail} 失败 ===`);
process.exit(fail === 0 ? 0 : 1);
