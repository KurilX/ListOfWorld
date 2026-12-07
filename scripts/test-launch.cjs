// launch 逻辑单测：URL 拼装、attach=1、管道回退顺序
// 不依赖 VRChat 安装，可在任何机器上跑。
const assert = require('node:assert');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const root = path.join(__dirname, '..');

async function importEsm(rel) {
  return import(pathToFileURL(path.join(root, rel)).href);
}

let pass = 0;
let fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`[OK] ${name}${extra ? ' — ' + extra : ''}`); }
  else { fail++; console.log(`[FAIL] ${name}${extra ? ' — ' + extra : ''}`); }
}

(async () => {
  const wl = await importEsm('web/src/world-link.js');
  const vl = require(path.join(root, 'electron/vrchat-launch.cjs'));

  const WID = 'wrld_4432ea9b-729c-46e3-8eaf-846aa0a37fdd';

  console.log('=== URL 拼装 ===');
  const u1 = wl.vrchatLaunchUrl(WID);
  check('默认带 attach=1', u1.includes('attach=1'), u1);
  check('id 参数正确', u1.includes(`id=${WID}`));
  check('ref 默认 listofworld', u1.includes('ref=listofworld'));

  const u2 = wl.vrchatLaunchUrl(WID, { instanceId: '12345~region(us)' });
  // URLSearchParams 会编码 : ~ ( )，解码后应还原成 worldId:instanceId
  const decodedId = decodeURIComponent(u2.match(/id=([^&]+)/)[1]);
  check('location 支持 instanceId', decodedId === `${WID}:12345~region(us)`, decodedId);

  const u3 = wl.vrchatLaunchUrl(WID, { shortName: 'abc123' });
  check('shortName 参数', u3.includes('shortName=abc123'));

  const u4 = wl.vrchatLaunchUrl(WID, { attach: false });
  check('可关闭 attach', !u4.includes('attach=1'), u4);

  check('非法 ID 返回 null', wl.vrchatLaunchUrl('nonsense') === null);

  console.log('\n=== withAttach 幂等 ===');
  check('已带 attach 不重复添加', vl.withAttach(u1) === u1);
  const noAttach = `vrchat://launch?ref=x&id=${WID}`;
  check('未带 attach 自动补上', vl.withAttach(noAttach).endsWith('&attach=1'));
  check('无 query 时用 ? 拼接', vl.withAttach('vrchat://launch').includes('?attach=1'));

  console.log('\n=== 回退顺序：管道失败 → launch.exe ===');
  const calls = [];
  const r1 = await vl.openInRunningVrchat(u1, {
    tryPipe: async () => { calls.push('pipe'); return { ok: false, reason: 'pipe-error: ENOENT' }; },
    resolveLauncher: async () => { calls.push('resolve'); return 'C:\\fake\\VRChat\\launch.exe'; },
    exec: (cmd, args, opts, cb) => { calls.push('launcher'); cb(null); }
  });
  check('管道失败后尝试 launcher', calls.includes('pipe') && calls.includes('launcher'), calls.join(' → '));
  check('回退成功 via=launcher', r1.ok && r1.via === 'launcher', JSON.stringify(r1));

  console.log('\n=== 管道成功时不调用 launcher ===');
  const calls2 = [];
  const r2 = await vl.openInRunningVrchat(u1, {
    tryPipe: async () => { calls2.push('pipe'); return { ok: true, via: 'pipe' }; },
    exec: () => { calls2.push('launcher'); }
  });
  check('管道成功走 via=pipe', r2.ok && r2.via === 'pipe', JSON.stringify(r2));
  check('管道成功不再调 launcher', !calls2.includes('launcher'), calls2.join(' → '));

  console.log('\n=== 两者都失败时返回原因 ===');
  const r3 = await vl.openInRunningVrchat(u1, {
    tryPipe: async () => ({ ok: false, reason: 'pipe-error: ENOENT' }),
    resolveLauncher: async () => null,
    exec: (cmd, args, opts, cb) => { const e = new Error('ENOENT'); e.code = 'ENOENT'; cb(e); }
  });
  check('都失败返回 ok=false', r3.ok === false);
  check('带回管道原因', !!r3.pipeReason, r3.pipeReason);
  check('带回 launcher 原因', !!r3.launcherReason, r3.launcherReason);

  console.log('\n=== 真实管道探测（本机没装 VRChat，应快速失败且不抛异常）===');
  const t0 = Date.now();
  const real = await vl.sendViaPipe(u1, 1200);
  const elapsed = Date.now() - t0;
  check('管道探测不抛异常', typeof real.ok === 'boolean', JSON.stringify(real));
  check('管道探测在超时内返回', elapsed < 3000, `${elapsed}ms`);
  check('本机无游戏时返回 false', real.ok === false, real.reason);

  console.log(`\n=== 结果: ${pass} 通过 / ${fail} 失败 ===`);
  process.exit(fail === 0 ? 0 : 1);
})();
