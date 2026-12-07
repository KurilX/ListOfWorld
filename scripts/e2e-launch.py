# 端到端验证：在真实打包版 Electron 里调用 window.electronAPI.launchVrchat
# 本机没装 VRChat，预期：管道失败 → launch.exe 找不到 → 回退 shell（degraded=true）
from playwright.sync_api import sync_playwright
import json

with sync_playwright() as p:
    b = p.chromium.connect_over_cdp('http://127.0.0.1:9223')
    ctx = b.contexts[0]
    page = ctx.pages[0] if ctx.pages else ctx.new_page()
    page.wait_for_load_state('domcontentloaded')
    page.wait_for_timeout(2000)

    has_api = page.evaluate("() => !!window.electronAPI?.launchVrchat")
    print('electronAPI.launchVrchat 可用:', '[OK]' if has_api else '[FAIL]')

    if has_api:
        # 直接调用 IPC，观察返回结构
        result = page.evaluate("""async () => {
          const url = 'vrchat://launch?ref=listofworld&id=wrld_4432ea9b-729c-46e3-8eaf-846aa0a37fdd&attach=1';
          try {
            return await window.electronAPI.launchVrchat(url);
          } catch (e) {
            return { threw: String(e) };
          }
        }""")
        print('IPC 返回:', json.dumps(result, ensure_ascii=False, indent=2))

    # 验证非法 URL 被拒绝
    bad = page.evaluate("""async () => {
      try { return await window.electronAPI.launchVrchat('https://evil.com'); }
      catch (e) { return { threw: String(e) }; }
    }""")
    print('非法 URL 结果:', json.dumps(bad, ensure_ascii=False))

    # 验证前端 toast 文案映射
    toast = page.evaluate("""async () => {
      const mod = await import('/src/launch-toast.js').catch(() => null);
      return mod ? 'module-loaded' : 'not-importable-in-prod';
    }""")
    print('launch-toast 模块:', toast)

    b.close()
