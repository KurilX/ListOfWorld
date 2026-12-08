// 浏览器地址解析回归：覆盖 VRChat 官网所有会落到「世界」的 URL 形态。
// 这些用例来自真实 Chrome 历史（2026-12-08），不是凭空构造的。
const assert = require('node:assert');
const path = require('node:path');
const { worldIdFromBrowserUrl, pickWorldId, looksLikeWorldLink } = require(path.join(__dirname, '..', 'electron', 'capture.cjs'));

const W = 'wrld_bff19df9-9b51-4444-809e-c4ad080c0ee0';
let pass = 0;
let fail = 0;

function check(name, got, want) {
  const ok = got === want;
  if (ok) { pass += 1; console.log(`[OK]   ${name}`); }
  else { fail += 1; console.log(`[FAIL] ${name}\n         got=${JSON.stringify(got)}\n        want=${JSON.stringify(want)}`); }
}

console.log('=== 详情页 ===');
check('/home/world/<id>', worldIdFromBrowserUrl(`https://vrchat.com/home/world/${W}`), W);
check('/home/world/<id>/info', worldIdFromBrowserUrl(`https://vrchat.com/home/world/${W}/info`), W);
check('/world/<id>', worldIdFromBrowserUrl(`https://vrchat.com/world/${W}`), W);
check('无协议 /home/world/<id>', worldIdFromBrowserUrl(`vrchat.com/home/world/${W}`), W);

console.log('\n=== 启动实例页（本次修复的重点）===');
check('/home/launch?worldId=<id>',
  worldIdFromBrowserUrl(`https://vrchat.com/home/launch?worldId=${W}`), W);
check('无协议 /home/launch?worldId=<id>',
  worldIdFromBrowserUrl(`vrchat.com/home/launch?worldId=${W}`), W);
check('/home/launch?worldId=<id>&instanceId=...',
  worldIdFromBrowserUrl(`https://vrchat.com/home/launch?worldId=${W}&instanceId=62962~region(us)`), W);
check('/home/launch/ 尾斜杠',
  worldIdFromBrowserUrl(`https://vrchat.com/home/launch/?worldId=${W}`), W);
check('参数顺序颠倒',
  worldIdFromBrowserUrl(`https://vrchat.com/home/launch?ref=vrchat.com&worldId=${W}`), W);
check('带 Cloudflare 噪声参数',
  worldIdFromBrowserUrl(`vrchat.com/home/launch?worldId=${W}&__cf_chl_rt_tk=abc123`), W);
check('hash 形态',
  worldIdFromBrowserUrl(`https://vrchat.com/home/launch#?worldId=${W}`), W);

console.log('\n=== 短链 ===');
check('vrch.at/<id>', worldIdFromBrowserUrl(`https://vrch.at/${W}`), W);

console.log('\n=== 不该识别的（避免误报）===');
check('其它站点', worldIdFromBrowserUrl('https://github.com/KurilX/ListOfWorld'), null);
check('vrchat 首页', worldIdFromBrowserUrl('https://vrchat.com/home'), null);
check('vrchat 搜索页', worldIdFromBrowserUrl(`https://vrchat.com/home/search/wrld_abc`), null);
check('launch 但没有 worldId', worldIdFromBrowserUrl('https://vrchat.com/home/launch'), null);
check('launch worldId 不是世界 ID', worldIdFromBrowserUrl('https://vrchat.com/home/launch?worldId=hello'), null);
check('chrome 内部页', worldIdFromBrowserUrl('chrome://newtab'), null);
check('空字符串', worldIdFromBrowserUrl(''), null);
check('null', worldIdFromBrowserUrl(null), null);
check('非 URL 文本', worldIdFromBrowserUrl('not a url at all'), null);

console.log('\n=== 剪贴板判定不受影响 ===');
check('剪贴板：裸 ID', looksLikeWorldLink(W), true);
check('剪贴板：世界链接', looksLikeWorldLink(`https://vrchat.com/world/${W}`), true);
check('剪贴板：启动页链接', looksLikeWorldLink(`https://vrchat.com/home/launch?worldId=${W}`), true);
check('剪贴板：普通文字', looksLikeWorldLink('这是一段普通文字'), false);
check('剪贴板：多行不触发', looksLikeWorldLink(`https://vrchat.com/home/launch?worldId=${W}\nhttps://vrchat.com/home/launch?worldId=${W}`), false);
check('pickWorldId 取到 ID', pickWorldId(`https://vrchat.com/home/launch?worldId=${W}`), W);

console.log(`\n=== 结果: ${pass} 通过 / ${fail} 失败 ===`);
process.exit(fail === 0 ? 0 : 1);
