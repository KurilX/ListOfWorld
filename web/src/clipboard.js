// 剪贴板读写：Electron 走预加载桥（主进程 clipboard 不受窗口焦点限制），
// 浏览器环境退回 navigator.clipboard，最后用 execCommand 兜底。
// 背景：VR 里用虚拟键盘按 Ctrl+V 很别扭，所以「粘贴剪贴板」按钮必须能在
// 窗口失焦（用户刚从浏览器切回来）的情况下也读得到内容。

export async function readClipboardText() {
  // 1) Electron 主进程剪贴板（最可靠）
  if (window.electronAPI?.readText) {
    try {
      const r = await window.electronAPI.readText();
      if (r && r.ok !== false) return String(r.text ?? '');
    } catch { /* 落到浏览器路径 */ }
  }
  // 2) 浏览器剪贴板 API（需要用户点按手势 + 窗口聚焦）
  if (navigator.clipboard?.readText) {
    try {
      return await navigator.clipboard.readText();
    } catch { /* 落到兜底 */ }
  }
  // 3) 都失败时给明确提示，别静默失败
  throw new Error('当前环境无法读取剪贴板，请手动粘贴');
}

export async function writeClipboardText(text) {
  if (window.electronAPI?.copyText) {
    try {
      const r = await window.electronAPI.copyText(String(text ?? ''));
      if (r?.ok !== false) return true;
    } catch { /* 落到浏览器路径 */ }
  }
  try {
    await navigator.clipboard.writeText(String(text ?? ''));
    return true;
  } catch {
    const input = document.createElement('input');
    input.value = String(text ?? '');
    document.body.appendChild(input);
    input.select();
    document.execCommand('copy');
    document.body.removeChild(input);
    return true;
  }
}
