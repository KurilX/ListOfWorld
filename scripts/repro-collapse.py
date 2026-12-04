# 复现搜索卡片塌陷：注入 18 条真实结构的结果卡片，测量高度
from playwright.sync_api import sync_playwright

BASE = 'http://127.0.0.1:5182'

MOCK_JS = """() => {
  const modal = document.querySelector('.search-modal');
  if (!modal) return 'no-modal';
  let host = modal.querySelector('.search-results');
  if (!host) {
    host = document.createElement('div');
    host.className = 'search-results';
    modal.appendChild(host);
  }
  const tags = ['game','race','multiplayer','water','chill','photo'];
  const items = [];
  for (let i = 0; i < 18; i++) {
    items.push(`<div class="result-card">
      <div class="r-cover" role="button">
        <span class="cover-placeholder">G</span>
        <span class="r-live">3</span>
      </div>
      <div class="r-body">
        <div class="r-name clickable">世界名称示例 ${i}</div>
        <div class="r-meta"><span class="m">作者${i}</span><span class="m">≤64</span></div>
        <div class="r-desc">这是一段描述文字，用于测试卡片高度是否正常。</div>
        <div class="tags r-tags">${tags.map(t => `<span class="tag">${t}</span>`).join('')}</div>
      </div>
      <div class="r-actions">
        <select><option>默认收藏</option></select>
        <select class="group-select"><option>未分组</option></select>
        <button class="btn primary sm">收藏</button>
      </div>
    </div>`);
  }
  host.innerHTML = items.join('');
  return host.querySelectorAll('.result-card').length;
}"""

with sync_playwright() as p:
    b = p.chromium.launch(headless=True)
    page = b.new_page(viewport={'width': 1597, 'height': 912})
    page.goto(BASE)
    page.wait_for_selector('.card, .empty', timeout=30000)
    page.wait_for_timeout(1200)
    page.locator('.toolbar .btn', has_text='搜索 VRChat').click()
    page.wait_for_timeout(900)

    n = page.evaluate(MOCK_JS)
    print('注入卡片数:', n)
    page.wait_for_timeout(600)

    data = page.evaluate("""() => {
      const out = [];
      document.querySelectorAll('.search-results .result-card').forEach((c, i) => {
        if (i >= 3) return;
        const cover = c.querySelector('.r-cover');
        const body = c.querySelector('.r-body');
        const acts = c.querySelector('.r-actions');
        const cr = c.getBoundingClientRect();
        out.push({
          idx: i,
          cardH: Math.round(cr.height),
          cardW: Math.round(cr.width),
          coverH: cover ? Math.round(cover.getBoundingClientRect().height) : null,
          bodyH: body ? Math.round(body.getBoundingClientRect().height) : null,
          actsH: acts ? Math.round(acts.getBoundingClientRect().height) : null
        });
      });
      const host = document.querySelector('.search-results');
      const hostCS = getComputedStyle(host);
      return {
        cards: out,
        hostH: Math.round(host.getBoundingClientRect().height),
        hostFlex: hostCS.flex,
        hostOverflow: hostCS.overflowY,
        hostDisplay: hostCS.display,
        autoRows: hostCS.gridAutoRows,
        alignContent: hostCS.alignContent
      };
    }""")
    print('容器:', {k: v for k, v in data.items() if k != 'cards'})
    print('前 3 张卡片:')
    for c in data['cards']:
        print(' ', c)

    page.screenshot(path='docs/repro-collapse.png')
    b.close()
