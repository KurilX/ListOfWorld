import { useEffect, useState } from 'react';
import { api } from './api.js';
import Icon from './Icon.jsx';

// 操作日志面板：显示日志位置、文件列表、最近内容，支持打开文件夹与复制
export default function LogPanel({ onClose, showToast }) {
  const [info, setInfo] = useState(null);
  const [preview, setPreview] = useState([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');

  useEffect(() => {
    (async () => {
      try {
        const i = await api.logs.info();
        setInfo(i);
        const r = await api.logs.recent(120);
        setPreview(r.lines || []);
      } catch (e) {
        setErr(e.message);
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  async function openDir() {
    if (window.electronAPI?.openLogDir) {
      const r = await window.electronAPI.openLogDir();
      if (r?.ok) showToast('已打开日志文件夹');
      else showToast(r?.error || '无法打开文件夹', 'error');
    } else if (info?.dir) {
      showToast(`日志目录：${info.dir}`);
    }
  }

  async function copyPath() {
    const path = info?.dir || '';
    try {
      if (window.electronAPI?.copyText) {
        const r = await window.electronAPI.copyText(path);
        if (r?.ok === false) throw new Error(r.error);
      } else {
        await navigator.clipboard.writeText(path);
      }
      showToast('路径已复制');
    } catch {
      showToast('复制失败', 'error');
    }
  }

  async function copyPreview() {
    const text = preview.join('\n');
    try {
      if (window.electronAPI?.copyText) {
        const r = await window.electronAPI.copyText(text);
        if (r?.ok === false) throw new Error(r.error);
      } else {
        await navigator.clipboard.writeText(text);
      }
      showToast(`已复制 ${preview.length} 行日志`);
    } catch {
      showToast('复制失败', 'error');
    }
  }

  return (
    <div className="modal-mask" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal log-modal">
        <div className="modal-head">
          <h3>操作日志</h3>
          <button className="close-x" onClick={onClose} title="关闭"><Icon name="close" size={15} /></button>
        </div>

        {loading ? (
          <div className="empty" style={{ padding: '30px 0' }}>读取中…</div>
        ) : err ? (
          <p className="err-inline">{err}</p>
        ) : (
          <>
            <div className="log-info">
              <div className="log-row">
                <span className="log-k">日志目录</span>
                <code className="log-v">{info?.dir}</code>
              </div>
              <div className="log-row">
                <span className="log-k">当前文件</span>
                <code className="log-v">{info?.file?.split(/[\\/]/).pop() || '（暂无）'}</code>
              </div>
              {info?.fallbackReason && (
                <div className="log-row">
                  <span className="log-k">说明</span>
                  <span className="log-note">{info.fallbackReason}</span>
                </div>
              )}
              <div className="log-row">
                <span className="log-k">历史文件</span>
                <span className="log-v">{info?.files?.length || 0} 个</span>
              </div>
            </div>

            <p className="hint">
              每次启动生成一个新文件（app-时间戳.jsonl）。记录内容包括：每一次点击、下拉变更、表单提交、接口调用与报错。
              排查问题时把这个目录里的文件发给我即可。
            </p>

            <div className="log-actions">
              <button className="btn" onClick={openDir}><Icon name="external" size={13} /> 打开日志文件夹</button>
              <button className="btn" onClick={copyPath}><Icon name="copy" size={13} /> 复制路径</button>
              <button className="btn" onClick={copyPreview} disabled={!preview.length}>
                <Icon name="copy" size={13} /> 复制最近 {preview.length} 行
              </button>
              <button className="btn" onClick={async () => {
                try {
                  const r = await api.logs.recent(300);
                  setPreview(r.lines || []);
                  showToast('已刷新');
                } catch (e) { showToast(e.message, 'error'); }
              }}>刷新</button>
            </div>

            <label>最近日志（{preview.length} 行）</label>
            <pre className="log-preview">{preview.length ? preview.join('\n') : '（暂无记录）'}</pre>
          </>
        )}
      </div>
    </div>
  );
}
