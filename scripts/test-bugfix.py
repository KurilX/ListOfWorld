# Bug 修复验证：跨分组重复收藏 + 默认目标 + 面板不丢失
from playwright.sync_api import sync_playwright
import json, urllib.request, urllib.error

BASE = 'http://127.0.0.1:5182'

def api(path, method='GET', body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, method=method, data=data)
    if data:
        req.add_header('Content-Type', 'application/json')
    try:
        with urllib.request.urlopen(req) as r:
            return r.status, json.loads(r.read().decode())
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read().decode())

print('=' * 60)
print('测试 1：跨分组重复收藏')
print('=' * 60)
lists = api('/api/lists')[1]
lst = lists[0]
groups = lst.get('groups', [])
print(f'列表: {lst["name"]}, 分组: {[g["name"] for g in groups]}')

if len(groups) < 2:
    print('[WARN] 分组不足 2 个，先建一个')
    api(f'/api/lists/{lst["id"]}/groups', 'POST', {'name': '测试分组'})
    lists = api('/api/lists')[1]
    groups = lists[0].get('groups', [])

g1, g2 = groups[0], groups[1]
TEST_WID = 'wrld_bugtest-' + '0001'

# 清理可能的残留
worlds = api('/api/worlds')[1]
for w in worlds:
    if w['worldId'] == TEST_WID:
        api(f'/api/worlds/{w["id"]}', 'DELETE')

# 1a. 收藏到分组 1
s1, r1 = api('/api/worlds', 'POST', {
    'listId': lst['id'], 'groupId': g1['id'],
    'url': f'https://vrchat.com/world/{TEST_WID}',
    'name': '跨组测试世界', 'description': 'x'
})
print(f'收藏到「{g1["name"]}」: HTTP {s1}', '[OK]' if s1 == 201 else '[FAIL]')

# 1b. 同一世界收藏到分组 2 —— 应允许
s2, r2 = api('/api/worlds', 'POST', {
    'listId': lst['id'], 'groupId': g2['id'],
    'url': f'https://vrchat.com/world/{TEST_WID}',
    'name': '跨组测试世界', 'description': 'x'
})
print(f'收藏到「{g2["name"]}」: HTTP {s2}', '[OK] 允许跨组' if s2 == 201 else f'[FAIL] 被拦截: {r2.get("error")}')

# 1c. 再收藏到分组 1（同组重复）—— 应 409
s3, r3 = api('/api/worlds', 'POST', {
    'listId': lst['id'], 'groupId': g1['id'],
    'url': f'https://vrchat.com/world/{TEST_WID}',
    'name': '跨组测试世界', 'description': 'x'
})
print(f'同组重复收藏: HTTP {s3}', '[OK] 正确拒绝' if s3 == 409 else '[FAIL] 应拒绝')
if s3 == 409:
    print(f'   提示: {r3.get("error")}')

# 1d. 收藏到不同列表（未分组）—— 应允许
if len(lists) > 1:
    other = lists[1]
    s4, r4 = api('/api/worlds', 'POST', {
        'listId': other['id'], 'groupId': None,
        'url': f'https://vrchat.com/world/{TEST_WID}',
        'name': '跨组测试世界', 'description': 'x'
    })
    print(f'收藏到另一列表「{other["name"]}」: HTTP {s4}', '[OK]' if s4 == 201 else f'[FAIL] {r4.get("error")}')

print()
print('=' * 60)
print('测试 2：面板是否仍正常（数据不丢失）')
print('=' * 60)
worlds = api('/api/worlds')[1]
test_worlds = [w for w in worlds if w['worldId'] == TEST_WID]
print(f'测试世界记录数: {len(test_worlds)}（应为 2~3，每个目标一条）')
for w in test_worlds:
    lname = next((l['name'] for l in lists if l['id'] == w['listId']), '?')
    gname = next((g['name'] for g in next((l for l in lists if l['id'] == w['listId']), {}).get('groups', []) if g['id'] == w['groupId']), '未分组')
    print(f'  - {lname} › {gname}')

# 校验没有孤儿
orphans = [w for w in worlds if not any(l['id'] == w['listId'] for l in lists)]
print(f'孤儿记录: {len(orphans)}', '[OK]' if len(orphans) == 0 else '[FAIL]')

with sync_playwright() as p:
    b = p.chromium.launch(headless=True)
    page = b.new_page(viewport={'width': 1440, 'height': 900})
    page.goto(BASE)
    page.wait_for_selector('.card, .empty', timeout=30000)
    page.wait_for_timeout(1500)

    total_badge = page.locator('.nav-item .count').first.inner_text()
    card_count = page.locator('.card').count()
    print(f'全部收藏计数: {total_badge}, 当前页渲染: {card_count} 张')

    # 点进列表看分组是否都在
    page.locator('.nav-tree .nav-main').first.click()
    page.wait_for_timeout(800)
    subs = page.locator('.nav-subitem').count()
    print(f'分组数: {subs}', '[OK] 面板正常' if subs > 0 else '[FAIL] 面板异常')

    # 点第一个分组确认能渲染
    if subs > 0:
        page.locator('.nav-subitem').first.click()
        page.wait_for_timeout(800)
        has_content = page.locator('.card, .empty').count() > 0
        print(f'分组内渲染: {"[OK]" if has_content else "[FAIL]"}')

    page.screenshot(path='docs/screenshot-bugfix-1.png')
    b.close()

print()
print('=' * 60)
print('清理测试数据')
print('=' * 60)
for w in test_worlds:
    api(f'/api/worlds/{w["id"]}', 'DELETE')
print(f'已删除 {len(test_worlds)} 条测试记录')
