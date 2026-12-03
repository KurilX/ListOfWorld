# 分页 UI 截图（清除搜索，显示分页条）
from playwright.sync_api import sync_playwright

with sync_playwright() as p:
    b = p.chromium.launch(headless=True)
    page = b.new_page(viewport={'width': 1440, 'height': 1000})
    page.goto('http://127.0.0.1:5182')
    page.wait_for_selector('.card', timeout=30000)
    page.wait_for_timeout(1500)

    # 滚到底看分页条
    page.evaluate("document.querySelector('.content').scrollTop = document.querySelector('.content').scrollHeight")
    page.wait_for_timeout(1200)
    page.screenshot(path='docs/screenshot-pagination.png')

    # 截取分页条局部
    el = page.locator('.pager')
    if el.count():
        el.screenshot(path='docs/screenshot-pager.png')
        print('pager screenshot saved')
    print('cards on page:', page.locator('.card').count())
    b.close()
