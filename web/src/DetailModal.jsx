import { useState } from 'react';
import Icon from './Icon.jsx';

// 官方 tags 清洗：author_tag_xxx → xxx；过滤 admin_*/system_* 内部标签
function cleanTags(rawTags) {
  return (rawTags || [])
    .filter((t) => !t.startsWith('admin_') && !t.startsWith('system_'))
    .map((t) => (t.startsWith('author_tag_') ? t.slice('author_tag_'.length) : t))
    .map((t) => t.trim())
    .filter(Boolean);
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
  const [copied, setCopied] = useState(false);

  async function copyUrl() {
    try {
      await navigator.clipboard.writeText(world.url);
      setCopied(true);
      showToast('链接已复制');
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // clipboard API 在非 https/权限场景可能不可用，降级 execCommand
      const input = document.createElement('input');
      input.value = world.url;
      document.body.appendChild(input);
      input.select();
      document.execCommand('copy');
      document.body.removeChild(input);
      setCopied(true);
      showToast('链接已复制');
      setTimeout(() => setCopied(false), 2000);
    }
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
          <button className="close-x" onClick={onClose} title="关闭"><Icon name="close" size={15} /></button>
        </div>

        <div className="detail-meta">
          {world.authorName && <span className="m"><Icon name="user" size={13} /> {world.authorName}</span>}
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
            <button className="btn sm" onClick={copyUrl}>{copied ? (<><Icon name="check" size={13} /> 已复制</>) : (<><Icon name="copy" size={13} /> 复制</>)}</button>
            <a className="btn sm" href={world.url} target="_blank" rel="noreferrer"><Icon name="external" size={13} /> 打开</a>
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
