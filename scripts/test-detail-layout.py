# 验证详情弹窗：长简介不顶掉封面，封面固定可见
from playwright.sync_api import sync_playwright

BASE = 'http://127.0.0.1:5182'

with sync_playwright() as p:
    b = p.chromium.launch(headless=True)
    page = b.new_page(viewport={'width': 1301, 'height': 938})
    page.goto(BASE)
    page.wait_for_selector('.card, .empty', timeout=30000)
    page.wait_for_timeout(1500)

    page.locator('.toolbar .btn', has_text='搜索 VRChat').click()
    page.wait_for_timeout(900)
    page.fill('.search-bar input', '孤')
    page.click('.search-bar .btn.primary')
    page.wait_for_selector('.result-card', timeout=30000)
    page.wait_for_timeout(3000)

    page.locator('.result-card .r-name').first.click()
    page.wait_for_timeout(1200)

    info = page.evaluate("""() => {
      const modal = document.querySelector('.search-detail');
      const cover = modal.querySelector('.sd-cover');
      const scroll = modal.querySelector('.sd-scroll');
      const foot = modal.querySelector('.modal-foot');
      const mr = modal.getBoundingClientRect();
      const cr = cover.getBoundingClientRect();
      const sr = scroll.getBoundingClientRect();
      const fr = foot.getBoundingClientRect();
      return {
        modalH: Math.round(mr.height),
        coverH: Math.round(cr.height),
        coverTop: Math.round(cr.top - mr.top),
        coverVisible: cr.height > 0 && cr.top >= mr.top - 1,
        scrollH: Math.round(sr.height),
        scrollScrollH: scroll.scrollHeight,
        scrollable: scroll.scrollHeight > scroll.clientHeight,
        footH: Math.round(fr.height),
        footVisible: fr.bottom <= mr.bottom + 1,
        descLen: (modal.querySelector('.sd-body p')?.innerText || '').length
      };
    }""")
    import json
    print(json.dumps(info, indent=2, ensure_ascii=False))

    # 滚动内容区到底，确认封面仍可见
    page.evaluate("() => { const s = document.querySelector('.sd-scroll'); s.scrollTop = s.scrollHeight; }")
    page.wait_for_timeout(600)
    after = page.evaluate("""() => {
      const modal = document.querySelector('.search-detail');
      const cover = modal.querySelector('.sd-cover');
      const cr = cover.getBoundingClientRect();
      const mr = modal.getBoundingClientRect();
      return { coverTop: Math.round(cr.top - mr.top), coverVisible: cr.height > 0 && cr.top >= mr.top - 1 };
    }""")
    print('滚动到底后:', after)

    page.screenshot(path='docs/screenshot-detail-fixed.png')
    b.close()
