import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Icon from './Icon.jsx';

// 自绘下拉框（替代原生 <select>）
// ---------------------------------------------------------------------------
// 为什么不用原生 <select>：
//   原生 select 展开的是一个独立的系统弹层（Chromium 内部 widget 窗口），
//   在 Electron 里它会受窗口层级、多屏缩放、以及父容器 overflow/backdrop-filter
//   影响，出现过「点了没反应 / 弹层跑到窗口外 / 选项点不中」的问题——
//   这正是「导入弹窗里没法展开子分组选择」那个 bug 的来源。
//   自绘下拉完全在 DOM 里渲染（portal 到 body），行为在任何环境都一致，可测可控。
//
// 交互：点击展开 / 再点收起 / 点外部收起 / Esc 收起 / ↑↓ 移动 / Enter 选中 /
//       Home End 跳首尾 / Tab 离开时收起。选项过多时列表内部滚动。
export default function Select({
  value,
  onChange,
  options = [],
  placeholder = '请选择',
  disabled = false,
  className = '',
  title,
  ariaLabel,
  name,
  emptyText = '（无可选项）'
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [pos, setPos] = useState(null);
  const btnRef = useRef(null);
  const popRef = useRef(null);

  // 统一成 { value, label, disabled? } 结构，兼容传字符串数组
  const items = useMemo(
    () => options.map((o) => (o && typeof o === 'object'
      ? { value: String(o.value ?? ''), label: String(o.label ?? o.value ?? ''), disabled: !!o.disabled }
      : { value: String(o), label: String(o), disabled: false })),
    [options]
  );

  const selectedIndex = items.findIndex((o) => o.value === (value ?? ''));
  const selected = selectedIndex >= 0 ? items[selectedIndex] : null;

  // 计算弹层位置：默认在下方，空间不足时翻到上方
  const reposition = useCallback(() => {
    const el = btnRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const vh = window.innerHeight;
    const vw = window.innerWidth;
    const rowH = 32;
    const want = Math.min(items.length * rowH + 12, 300);
    const below = vh - r.bottom - 8;
    const above = r.top - 8;
    const flip = below < Math.min(want, 160) && above > below;
    const width = Math.max(r.width, 160);
    const left = Math.min(Math.max(8, r.left), Math.max(8, vw - width - 8));
    setPos({
      width,
      left,
      top: flip ? undefined : r.bottom + 4,
      bottom: flip ? vh - r.top + 4 : undefined,
      maxHeight: Math.max(120, flip ? Math.min(above, 300) : Math.min(below, 300))
    });
  }, [items.length]);

  const openList = useCallback(() => {
    if (disabled) return;
    reposition();
    setActive(selectedIndex >= 0 ? selectedIndex : items.findIndex((o) => !o.disabled));
    setOpen(true);
  }, [disabled, items, reposition, selectedIndex]);

  const close = useCallback(() => {
    setOpen(false);
    setActive(-1);
  }, []);

  const choose = useCallback((idx) => {
    const it = items[idx];
    if (!it || it.disabled) return;
    close();
    const changed = it.value !== (value ?? '');
    if (changed) {
      onChange?.(it.value);
      // 抛一个原生 change 事件：操作日志（ui-logger 监听 change）和外部监听都能看到。
      // 必须等 React 把新值渲染到 DOM 之后再抛，否则日志里记到的还是旧文案。
      requestAnimationFrame(() => {
        try { btnRef.current?.dispatchEvent(new Event('change', { bubbles: true })); } catch { /* ignore */ }
      });
    }
    // 关闭后把焦点还给触发器，键盘连续操作时不丢焦点
    requestAnimationFrame(() => btnRef.current?.focus());
  }, [items, onChange, value, close]);

  // 打开时：点外部 / 滚动 / 改尺寸 / 按 Esc 一律收起，避免弹层飘在错误位置
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => {
      if (popRef.current?.contains(e.target)) return;
      if (btnRef.current?.contains(e.target)) return;
      close();
    };
    const onScroll = (e) => {
      if (popRef.current?.contains(e.target)) return; // 列表自身滚动不算
      close();
    };
    // Esc 全局兜底：弹层自己没拿到焦点时（比如刚点完别处）也能关掉
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      close();
      btnRef.current?.focus();
    };
    const onResize = () => close();
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    };
  }, [open, close]);

  // 展开后让选中项进入可视区
  useLayoutEffect(() => {
    if (!open || !popRef.current) return;
    const el = popRef.current.querySelector('[data-active="true"]');
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest' });
    }
  }, [open, active]);

  function onButtonKeyDown(e) {
    if (disabled) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) return openList();
      e.stopPropagation();
    }
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (open) choose(active);
      else openList();
    } else if (e.key === 'Escape' && open) {
      e.preventDefault();
      close();
    }
  }

  function onPopKeyDown(e) {
    if (e.key === 'Escape') { e.preventDefault(); close(); btnRef.current?.focus(); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!items.length) return;
      const dir = e.key === 'ArrowDown' ? 1 : -1;
      let i = active;
      for (let n = 0; n < items.length; n += 1) {
        i = (i + dir + items.length) % items.length;
        if (!items[i].disabled) break;
      }
      setActive(i);
      return;
    }
    if (e.key === 'Home') { e.preventDefault(); setActive(items.findIndex((o) => !o.disabled)); return; }
    if (e.key === 'End') {
      e.preventDefault();
      for (let i = items.length - 1; i >= 0; i -= 1) if (!items[i].disabled) { setActive(i); break; }
      return;
    }
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(active); return; }
    if (e.key === 'Tab') close();
  }

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        name={name}
        title={title}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        className={`sel ${open ? 'open' : ''} ${disabled ? 'disabled' : ''} ${className}`}
        onClick={() => (open ? close() : openList())}
        onKeyDown={onButtonKeyDown}
        data-select-value={value ?? ''}
      >
        <span className={`sel-label ${selected ? '' : 'ph'}`}>{selected ? selected.label : placeholder}</span>
        <Icon name="chevron" size={13} className="sel-caret" />
      </button>

      {open && pos && createPortal(
        <div
          ref={(el) => {
            popRef.current = el;
            // 打开后把焦点移到列表上，键盘可直接操作
            if (el && document.activeElement !== el) el.focus({ preventScroll: true });
          }}
          className="sel-pop"
          role="listbox"
          tabIndex={-1}
          style={{
            left: pos.left,
            width: pos.width,
            top: pos.top,
            bottom: pos.bottom,
            maxHeight: pos.maxHeight
          }}
          onKeyDown={onPopKeyDown}
        >
          {items.length === 0 && <div className="sel-empty">{emptyText}</div>}
          {items.map((o, i) => (
            <div
              key={`${o.value}#${i}`}
              role="option"
              aria-selected={o.value === (value ?? '')}
              data-active={i === active ? 'true' : 'false'}
              className={`sel-opt ${o.value === (value ?? '') ? 'sel-opt-on' : ''} ${o.disabled ? 'sel-opt-disabled' : ''}`}
              onMouseEnter={() => !o.disabled && setActive(i)}
              onMouseDown={(e) => { e.preventDefault(); choose(i); }}
            >
              <span className="sel-opt-label">{o.label}</span>
              {o.value === (value ?? '') && <Icon name="check" size={12} />}
            </div>
          ))}
        </div>,
        document.body
      )}
    </>
  );
}
