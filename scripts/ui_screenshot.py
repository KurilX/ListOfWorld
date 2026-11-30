# UI 验证：排序持久化 + 侧边栏子分组 + 收藏导入分组预览
from playwright.sync_api import sync_playwright

BASE = 'http://127.0.0.1:5182'

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
    page = browser.new_page(viewport={'width': 1440, 'height': 900})
    page.goto(BASE)
    page.wait_for_load_state('networkidle')
    page.wait_for_selector('.card', timeout=10000)
    page.wait_for_timeout(600)
    page.screenshot(path='docs/screenshot-main.png', full_page=True)

    # 1) 默认排序是「最新添加」
    sort_val = page.locator('.toolbar select').nth(1).input_value()
    print('default sort:', sort_val)

    # 2) 切到「名称 A→Z」并刷新，验证 localStorage 持久化
    page.locator('.toolbar select').nth(1).select_option('name-asc')
    page.wait_for_timeout(300)
    page.reload()
    page.wait_for_load_state('networkidle')
    page.wait_for_selector('.card', timeout=10000)
    persisted = page.locator('.toolbar select').nth(1).input_value()
    print('sort after reload:', persisted, '(expect name-asc)')
    # 恢复默认
    page.locator('.toolbar select').nth(1).select_option('createdAt-desc')

    # 3) 收藏导入弹窗的分组预览
    page.click('.account-entry')
    page.wait_for_selector('.account-modal', timeout=5000)
    page.click('text=导入官方收藏')
    page.wait_for_selector('.fav-group', timeout=30000)
    page.wait_for_timeout(500)
    groups = page.locator('.fav-group').count()
    print('fav groups shown:', groups)
    page.screenshot(path='docs/screenshot-favimport.png')

    browser.close()
print('done')
