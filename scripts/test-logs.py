# 验证操作日志：点击/变更/接口是否都被记录
from playwright.sync_api import sync_playwright
import json, time, urllib.request, os

BASE = 'http://127.0.0.1:5182'

def api(path):
    with urllib.request.urlopen(BASE + path) as r:
        return json.loads(r.read().decode())

with sync_playwright() as p:
    b = p.chromium.launch(headless=True)
    page = b.new_page(viewport={'width': 1440, 'height': 900})
    page.goto(BASE)
    page.wait_for_selector('.card, .empty', timeout=30000)
    page.wait_for_timeout(1200)

    # 一系列真实操作：点列表、点分组、开弹窗、切换排序
    page.locator('.nav-tree .nav-main').first.click()
    page.wait_for_timeout(500)
    page.locator('.nav-subitem').nth(1).click()
    page.wait_for_timeout(500)
    page.locator('.toolbar select').nth(1).select_option('name-asc')
    page.wait_for_timeout(500)

    # 打开日志面板
    page.locator('.log-entry').click()
    page.wait_for_selector('.log-modal', timeout=5000)
    page.wait_for_timeout(800)
    page.screenshot(path='docs/screenshot-log-panel.png')

    # 读面板上的日志内容
    preview_lines = page.locator('.log-preview').inner_text().split('\n')
    print(f'面板显示日志行数: {len(preview_lines)}')
    print('前 3 行:')
    for l in preview_lines[:3]:
        print('  ', l[:140])

    # 关闭日志面板
    page.locator('.log-modal .close-x').click()
    page.wait_for_timeout(1500)
    b.close()

# 等日志 flush
time.sleep(2)

# 从服务端读日志文件
info = api('/api/logs/info')
print(f'\n日志目录: {info["dir"]}')
print(f'日志文件: {os.path.basename(info["file"]) if info.get("file") else "?"}')

recent = api('/api/logs/recent?limit=200')
lines = recent['lines']
print(f'总行数: {recent["totalLines"]}')

# 统计事件类型
types = {}
for line in lines:
    try:
        ev = json.loads(line)
        types[ev['event']] = types.get(ev['event'], 0) + 1
    except Exception:
        pass

print('\n事件类型统计:')
for k, v in sorted(types.items(), key=lambda x: -x[1]):
    print(f'  {k}: {v}')

# 关键验证
has_click = any('ui.click' in line for line in lines)
has_change = any('ui.change' in line for line in lines)
has_http = any('http.request' in line for line in lines)
has_init = any('logger.init' in line for line in lines)

print('\n验证:')
print(f'  记录点击 (ui.click):     {"[OK]" if has_click else "[FAIL]"}')
print(f'  记录变更 (ui.change):    {"[OK]" if has_change else "[FAIL]"}')
print(f'  记录接口 (http.request): {"[OK]" if has_http else "[FAIL]"}')
print(f'  记录初始化 (logger.init):{"[OK]" if has_init else "[FAIL]"}')

# 打印几条点击样本
print('\n点击样本:')
for line in lines:
    try:
        ev = json.loads(line)
        if ev['event'].startswith('ui.click'):
            print(f'  {ev["data"].get("detail", "")[:110]}')
    except Exception:
        pass
    if sum(1 for l in lines[:lines.index(line)+1] if 'ui.click' in l) >= 6:
        break
