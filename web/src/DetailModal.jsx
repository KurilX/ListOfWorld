import { useState } from 'react';
import Icon from './Icon.jsx';
import { openInVrchat } from './world-link.js';

// 官方 tags 清洗：author_tag_xxx → xxx；过滤 admin_*/system_* 内部标签
function cleanTags(rawTags) {
  return (rawTags || [])
    .filter((t) => !t.startsWith('admin_') && !t.startsWith('system_'))
    .map((t) => (t.startsWith('author_tag_') ? t.slice('author_tag_'.length) : t))
    .map((t) => t.trim())
    .filter(Boolean);
}

// 复制文本：Electron 下走预加载桥（主进程 clipboard 不受焦点限制），
// 浏览器下用 navigator.clipboard，再兜底 execCommand
async function copyText(text) {
  if (window.electronAPI?.copyText) {
    try {
      const r = await window.electronAPI.copyText(text);
      if (r?.ok !== false) return true;
    } catch { /* 落到浏览器路径 */ }
  }
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const input = document.createElement('input');
    input.value = text;
    document.body.appendChild(input);
    input.select();
    document.execCommand('copy');
    document.body.removeChild(input);
    return true;
  }
}

function fmtDate(iso) {
  try {
    return new Date(iso).toLocaleString('zh-CN', {
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit'
    });
  } catch { return iso; }
}

export default function DetailModal({ world, listName, onEdit, onClose, showToast }) {
  const [copied, setCopied] = useState(null); // 'name' | 'author' | 'url' | null

  function flash(key, msg) {
    setCopied(key);
    showToast(msg);
    setTimeout(() => setCopied(null), 2000);
  }

  async function copyName() {
    await copyText(world.name);
    flash('name', '世界名已复制');
  }

  async function copyAuthor() {
    if (!world.authorName) return showToast('该世界没有作者信息', 'error');
    await copyText(world.authorName);
    flash('author', '作者名已复制');
  }

  async function copyUrl() {
    await copyText(world.url);
    flash('url', '链接已复制');
  }

  return (
    <div className="modal-mask" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal detail-modal">
        <div className="detail-cover">
          {world.imageUrl
            ? <img src={world.imageUrl} alt={world.name}
                   onError={(e) => { e.currentTarget.style.display = 'none'; }} />
            : <span className="cover-placeholder"><Icon name="globe" size={64} strokeWidth={1.2} /></span>}
        </div>

        <div className="detail-head">
          <h3 title={world.name}>{world.name}</h3>
          <div className="head-actions">
            <button className="icon-btn" title="复制世界名" onClick={copyName}>
              {copied === 'name' ? <Icon name="check" size={14} /> : <Icon name="copy" size={14} />}
            </button>
            <button className="close-x" onClick={onClose} title="关闭"><Icon name="close" size={15} /></button>
          </div>
        </div>

        <div className="detail-meta">
          {world.authorName && (
            <span className="m">
              <Icon name="user" size={13} /> {world.authorName}
              <button className="mini-copy" title="复制作者名" onClick={copyAuthor}>
                {copied === 'author' ? <Icon name="check" size={11} /> : <Icon name="copy" size={11} />}
              </button>
            </span>
          )}
          {world.capacity && <span className="m"><Icon name="users" size={13} /> 容量 ≤{world.capacity}</span>}
          <span className="m"><Icon name="calendar" size={13} /> 添加于 {fmtDate(world.createdAt)}</span>
          <span className="badge">{listName}</span>
          <span className={`badge ${world.releaseStatus === 'private' ? 'private' : 'public'}`}>
            {world.releaseStatus === 'private' ? '私有' : '公开'}
          </span>
        </div>

        {world.url && (
          <div className="url-row">
            <input readOnly value={world.url} onFocus={(e) => e.target.select()} />
            <button className="btn sm" onClick={copyUrl}>{copied === 'url' ? (<><Icon name="check" size={13} /> 已复制</>) : (<><Icon name="copy" size={13} /> 复制</>)}</button>
            <button
              className="btn sm play"
              title="用 vrchat:// 协议启动游戏并进入这个世界"
              onClick={async () => {
                const r = await openInVrchat(world.worldId || world.url);
                if (r.ok) showToast(r.browser ? '正在唤起 VRChat…' : '已唤起 VRChat');
                else showToast(`唤起失败：${r.error}`, 'error');
              }}
            ><Icon name="play" size={13} /> 在 VRChat 中打开</button>
            <a
              className="btn sm"
              href={world.url}
              target="_blank"
              rel="noreferrer"
              onClick={(e) => {
                // Electron 里 window.open 会被拦截，改走主进程 shell.openExternal
                if (window.electronAPI?.openExternal) {
                  e.preventDefault();
                  window.electronAPI.openExternal(world.url);
                }
              }}
            ><Icon name="external" size={13} /> 网页</a>
          </div>
        )}

        <div className="detail-body">
          <label>简介</label>
          <p className="detail-desc">{world.description || '（无简介）'}</p>

          {world.note && (
            <>
              <label>备注</label>
              <p className="detail-note">{world.note}</p>
            </>
          )}

          <label>标签</label>
          <div className="tags">
            {cleanTags(world.tags).length
              ? cleanTags(world.tags).map((t, i) => <span className="tag" key={i}>{t}</span>)
              : <span className="dim">（无标签）</span>}
          </div>
        </div>

        <div className="modal-foot">
          <button className="btn" onClick={onClose}>关闭</button>
          <button className="btn primary" onClick={onEdit}><Icon name="edit" size={13} /> 编辑</button>
        </div>
      </div>
    </div>
  );
}
