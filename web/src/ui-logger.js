// 前端操作日志：记录每一次点击、弹窗、表单提交、错误
// 设计要点：
// - 全局捕获阶段监听 click / change / submit / keydown，不侵入现有组件
// - 批量上报（默认 1.5s 或攒够 20 条），避免每次点击都发请求
// - 记录可定位的信息：元素标签、类名、文案、data-* 标识，足够还原操作路径
// - 敏感输入（密码框）不记录内容

const ENDPOINT = '/api/logs/client';
const FLUSH_INTERVAL = 1500;
const MAX_BATCH = 20;
const MAX_QUEUE = 500;

let queue = [];
let timer = null;
let started = false;
let seq = 0;

function safeText(s, limit = 80) {
  if (!s) return '';
  return String(s).replace(/\s+/g, ' ').trim().slice(0, limit);
}

// 生成能定位元素的选择器描述：标签 + 主要类名 + 关键属性
function describe(el) {
  if (!el || el.nodeType !== 1) return 'unknown';
  const tag = el.tagName.toLowerCase();
  const cls = (el.className && typeof el.className === 'string')
    ? el.className.split(/\s+/).filter(Boolean).slice(0, 3).join('.')
    : '';
  const id = el.id ? `#${el.id}` : '';
  const title = el.getAttribute?.('title');
  const aria = el.getAttribute?.('aria-label');
  const name = el.getAttribute?.('name');
  const parts = [tag + id + (cls ? '.' + cls : '')];
  if (title) parts.push(`[title="${safeText(title, 30)}"]`);
  if (aria) parts.push(`[aria="${safeText(aria, 30)}"]`);
  if (name) parts.push(`[name="${safeText(name, 30)}"]`);
  return parts.join('');
}

// 找到有意义的文案：按钮文字、标题、选项值
function meaningfulText(el) {
  if (!el) return '';
  const tag = el.tagName?.toLowerCase();
  if (tag === 'input') {
    if (el.type === 'password') return '(密码已隐藏)';
    if (el.type === 'checkbox' || el.type === 'radio') return el.checked ? 'checked' : 'unchecked';
    return safeText(el.value, 60);
  }
  if (tag === 'select') {
    return safeText(el.options?.[el.selectedIndex]?.text || el.value, 40);
  }
  // 自绘下拉（.sel）：读它当前的 data-select-value + 显示的文案
  if (el.dataset?.selectValue !== undefined) {
    return safeText(el.textContent || el.dataset.selectValue, 40);
  }
  return safeText(el.innerText || el.textContent || el.value, 80);
}

function enqueue(type, detail, extra = {}) {
  seq += 1;
  const ev = {
    t: new Date().toISOString(),
    n: seq,
    type,
    detail: safeText(detail, 200),
    route: location.hash || location.pathname,
    ...extra
  };
  queue.push(ev);
  if (queue.length > MAX_QUEUE) queue = queue.slice(-MAX_QUEUE);
  scheduleFlush();
}

function scheduleFlush() {
  if (timer) return;
  timer = setTimeout(flush, FLUSH_INTERVAL);
}

export function flush() {
  if (timer) { clearTimeout(timer); timer = null; }
  if (queue.length === 0) return;
  const batch = queue.splice(0, MAX_BATCH);
  const body = JSON.stringify({ events: batch });
  // 优先 sendBeacon（页面关闭也能发出），否则 fetch keepalive
  try {
    if (navigator.sendBeacon) {
      const blob = new Blob([body], { type: 'application/json' });
      const ok = navigator.sendBeacon(ENDPOINT, blob);
      if (ok) return;
    }
  } catch { /* 走 fetch */ }
  fetch(ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
    keepalive: true
  }).catch(() => { /* 日志失败不影响功能 */ });
}

export function startUILogging() {
  if (started) return;
  started = true;

  enqueue('session.start', '应用启动', {
    ua: safeText(navigator.userAgent, 120),
    lang: navigator.language,
    screen: `${screen.width}x${screen.height}`
  });

  // 1) 点击：捕获阶段，任何元素的点击都会记录
  document.addEventListener('click', (e) => {
    const el = e.target.closest?.('button, a, select, input, [role="button"], [role="option"], .card, .nav-item, .nav-subitem, .icon-btn, .pager-num, .pager-btn, .sel, .sel-opt, .set-row, .cap-row') || e.target;
    const desc = describe(el);
    const txt = meaningfulText(el);
    enqueue('click', `点击 ${desc}${txt ? ` 「${txt}」` : ''}`, { selector: desc, text: txt });
  }, true);

  // 2) 表单变更：下拉、输入框失焦、勾选
  document.addEventListener('change', (e) => {
    const el = e.target;
    const desc = describe(el);
    const txt = meaningfulText(el);
    enqueue('change', `变更 ${desc} → ${txt}`, { selector: desc, text: txt });
  }, true);
  // 3) 表单提交
  document.addEventListener('submit', (e) => {
    enqueue('submit', `提交表单 ${describe(e.target)}`);
  }, true);

  // 4) 回车/快捷键（只记特殊键，避免噪音）
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      enqueue('key', `按下 Enter（${describe(e.target)}）`, { selector: describe(e.target) });
    } else if (e.key === 'Escape') {
      enqueue('key', '按下 Esc');
    }
  }, true);

  // 5) 前端异常
  window.addEventListener('error', (e) => {
    enqueue('js.error', `${e.message} @ ${e.filename}:${e.lineno}`, {
      stack: safeText(e.error?.stack, 500)
    });
    flush();
  });
  window.addEventListener('unhandledrejection', (e) => {
    enqueue('js.rejection', safeText(String(e.reason), 300));
    flush();
  });

  // 6) 页面关闭前把剩余日志发出去
  window.addEventListener('beforeunload', () => {
    enqueue('session.end', '应用关闭');
    flush();
  });
}

// 供业务代码主动记录关键业务节点（如「收藏成功」「导入完成」）
export function logAction(detail, extra = {}) {
  enqueue('action', detail, extra);
}
