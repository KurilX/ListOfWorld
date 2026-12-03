# 分页功能验证
from playwright.sync_api import sync_playwright
import time

with sync_playwright() as p:
    b = p.chromium.launch(headless=True)
    page = b.new_page(viewport={'width': 1440, 'height': 900})
    page.goto('http://127.0.0.1:5182')
    page.wait_for_selector('.card', timeout=30000)
    page.wait_for_timeout(1000)

    total = page.evaluate("""() => {
      const t = document.querySelector('.section-count').innerText;
      const m = t.match(/共\\s*(\\d+)\\s*个/);
      return m ? Number(m[1]) : -1;
    }""")
    print(f'总条数: {total}')

    per_page = page.locator('.card').count()
    print(f'第1页卡片数: {per_page}  (期望 <= 50)')

    pager = page.locator('.pager').count()
    print(f'分页控件存在: {pager == 1}')

    total_pages = page.evaluate("""() => {
      const el = document.querySelector('.pager-total');
      if (!el) return -1;
      return Number(el.innerText.replace(/[^0-9]/g, ''));
    }""")
    print(f'总页数: {total_pages}  (期望 {max(1, -(-total // 50))})')

    # 点击第 2 页
    t0 = time.time()
    page.locator('.pager-num', has_text='2').first.click()
    page.wait_for_timeout(800)
    t_page2 = (time.time() - t0) * 1000
    cards2 = page.locator('.card').count()
    active = page.locator('.pager-num.active').inner_text()
    scroll_top = page.evaluate("document.querySelector('.content').scrollTop")
    print(f'第2页: cards={cards2}  active={active}  耗时={t_page2:.0f}ms  scrollTop={scroll_top}')

    # 下一页按钮
    page.locator('.pager-btn', has_text='下一页').click()
    page.wait_for_timeout(700)
    print(f'下一页后 active={page.locator(".pager-num.active").inner_text()}')

    # 上一页
    page.locator('.pager-btn', has_text='上一页').click()
    page.wait_for_timeout(700)
    print(f'上一页后 active={page.locator(".pager-num.active").inner_text()}')

    # 跳页
    page.fill('.pager-jump input', str(total_pages))
    page.press('.pager-jump input', 'Enter')
    page.wait_for_timeout(800)
    print(f'跳到最后页 active={page.locator(".pager-num.active").inner_text()}, cards={page.locator(".card").count()}')
    next_disabled = page.locator('.pager-btn', has_text='下一页').is_disabled()
    print(f'最后页"下一页"禁用: {next_disabled}')

    # 筛选后应回到第 1 页
    page.select_option('.toolbar select', 'private')
    page.wait_for_timeout(700)
    pager_after = page.locator('.pager').count()
    print(f'切私有过滤后分页控件: {pager_after} (结果少时可能无分页)')

    page.select_option('.toolbar select', 'all')
    page.wait_for_timeout(700)
    print(f'切回全部 active={page.locator(".pager-num.active").inner_text() if page.locator(".pager-num.active").count() else "n/a"}')

    # 搜索后回第 1 页
    page.fill('.search', 'bar')
    page.wait_for_timeout(800)
    print(f'搜索后 cards={page.locator(".card").count()}')

    page.screenshot(path='docs/screenshot-pagination.png', full_page=False)
    b.close()
print('done')
