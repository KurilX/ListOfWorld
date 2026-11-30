// 接口冒烟测试：node scripts/smoke.mjs [baseUrl]
// 前置：服务已启动（npm start 或 npm run dev）
const BASE = process.argv[2] || 'http://127.0.0.1:5182';

const results = [];
function check(name, cond, extra = '') {
  results.push({ name, pass: !!cond, extra });
  console.log(`${cond ? '✅' : '❌'} ${name}${extra ? ' — ' + extra : ''}`);
}

async function req(method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

// 两个候选世界：#1 确认存在；#2 若 ID 失效则自动走「手填名称」降级路径
const DEMO_WORLDS = [
  { url: 'https://vrchat.com/world/wrld_4432ea9b-729c-46e3-8eaf-846aa0a37fdd', expect: 'VRChat Home' },
  { url: 'https://vrchat.com/world/wrld_6caf3208-5fca-4678-a78f-09c5329b7d18', expect: 'Black Cat(若存在)' } // 容错：抓取失败仅告警
];

const jar = { lists: [], worlds: [] };

try {
  // ---------- lists ----------
  let r = await req('GET', '/api/lists');
  check('GET /api/lists 200', r.status === 200);
  const initialListCount = r.data.length;
  jar.baseList = r.data[0];

  r = await req('POST', '/api/lists', { name: '测试列表A' });
  check('POST /api/lists 创建', r.status === 201 && r.data.name === '测试列表A');
  jar.listA = r.data;

  r = await req('POST', '/api/lists', { name: '' });
  check('空名列表被拒绝(400)', r.status === 400);

  r = await req('PATCH', `/api/lists/${jar.listA.id}`, { name: '测试列表A-改名' });
  check('PATCH 列表改名', r.status === 200 && r.data.name === '测试列表A-改名');

  // ---------- worlds：真实抓取 ----------
  // 若库中已存在该演示世界（如截图演示数据），先移除再测，保证断言独立
  const existList = await req('GET', '/api/worlds');
  const dupOld = existList.data.find((w) => w.worldId === 'wrld_4432ea9b-729c-46e3-8eaf-846aa0a37fdd');
  if (dupOld) await req('DELETE', `/api/worlds/${dupOld.id}`);

  r = await req('POST', '/api/worlds', { listId: jar.listA.id, url: DEMO_WORLDS[0].url, note: '冒烟测试演示数据' });
  check('添加世界#1 + 自动抓取', r.status === 201 && r.data.source === 'vrchat-api' && !!r.data.imageUrl, `name=${r.data?.name}`);
  jar.w1 = r.data;

  r = await req('POST', '/api/worlds', { listId: jar.listA.id, url: DEMO_WORLDS[0].url });
  check('重复添加被拒绝(409)', r.status === 409);

  r = await req('POST', '/api/worlds', { listId: jar.listA.id, url: DEMO_WORLDS[1].url, tags: ['演示'] });
  if (r.status === 201) {
    check('添加世界#2 + 自动抓取', true, `name=${r.data.name}`);
    jar.w2 = r.data;
  } else if (r.status === 502) {
    // 该演示 ID 不存在/抓取失败是预期内的降级场景：接口应报 502 而不是 500
    check('添加世界#2 抓取失败返回502(不崩溃)', true, `error=${(r.data?.error || '').slice(0, 40)}…`);
    r = await req('POST', '/api/worlds', { listId: jar.listA.id, url: DEMO_WORLDS[1].url, name: '演示世界(手填)' });
    check('抓取失败时手填名称可保存', r.status === 201);
    jar.w2 = r.data;
  } else {
    check('添加世界#2 抓取失败返回502(不崩溃)', false, `status=${r.status}`);
  }

  r = await req('POST', '/api/worlds', { listId: jar.baseList.id, url: 'not-a-url' });
  check('非法链接被拒绝(400)', r.status === 400);

  // ---------- 编辑 / 刷新 / 移动 ----------
  r = await req('PATCH', `/api/worlds/${jar.w1.id}`, { note: '已被编辑过', tags: ['测试', '冒烟'] });
  check('PATCH 世界备注/标签', r.status === 200 && r.data.note === '已被编辑过' && r.data.tags.length === 2);

  r = await req('POST', `/api/worlds/${jar.w1.id}/refresh`);
  check('POST 重新抓取情报', r.status === 200 && !!r.data.imageUrl);

  r = await req('PATCH', `/api/worlds/${jar.w2.id}`, { listId: jar.baseList.id });
  check('PATCH 移动到其他列表', r.status === 200 && r.data.listId === jar.baseList.id);

  // ---------- 查询与排序 ----------
  r = await req('GET', `/api/worlds?listId=${jar.listA.id}`);
  const inA = r.data;
  check('按列表过滤查询', r.status === 200 && inA.every((w) => w.listId === jar.listA.id));

  r = await req('GET', '/api/worlds');
  const validTimes = r.data.every((w) => !Number.isNaN(new Date(w.createdAt).getTime()));
  check('时间戳合法(排序由前端完成)', validTimes, `${r.data.length} 条记录`);

  // ---------- 删除 ----------
  r = await req('DELETE', `/api/worlds/${jar.w2.id}`);
  check('DELETE 世界', r.status === 200);

  r = await req('DELETE', `/api/lists/${jar.listA.id}`);
  check('DELETE 列表(连带世界)', r.status === 200);
  r = await req('GET', '/api/worlds');
  check('列表删除后其下世界一并删除', r.data.every((w) => w.listId !== jar.listA.id));

  // ---------- 守卫：最后一个列表不可删 ----------
  r = await req('GET', '/api/lists');
  const lastId = r.data[0].id;
  if (r.data.length === 1) {
    r = await req('DELETE', `/api/lists/${lastId}`);
    check('最后一个列表不可删除(400)', r.status === 400);
  } else {
    check('最后一个列表不可删除(400)', true, '跳过：存在多个列表');
  }

  // ---------- 静态页 ----------
  const page = await fetch(BASE + '/');
  const html = await page.text();
  check('前端页面托管 200', page.status === 200 && html.includes('<div id="root">'));

  const failed = results.filter((x) => !x.pass);
  console.log(`\n=== 结果: ${results.length - failed.length}/${results.length} 通过 ===`);
  process.exit(failed.length ? 1 : 0);
} catch (err) {
  console.error('冒烟测试异常:', err);
  process.exit(2);
}
