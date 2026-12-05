import { useEffect, useMemo, useState } from 'react';
import { api } from './api.js';
import Icon from './Icon.jsx';
import Select from './Select.jsx';
import { thumbUrl } from './image-utils.js';
import { worldUrl, vrchatLaunchUrl } from './world-link.js';
import { writeClipboardText } from './clipboard.js';

// 捕获询问弹窗
// ---------------------------------------------------------------------------
// 剪贴板里出现了世界链接、或浏览器打开了 VRChat 世界详情页时，这里弹出来问一句：
// 「检测到 N 个世界，要导入吗？导到哪儿？」
// 支持多选、单个忽略、一键全选；目标列表/子分组默认跟随当前视图。
export default function CapturePrompt({ items, lists, defaultListId, defaultGroupId = '', onImported, onDismiss, showToast }) {
  const [rows, setRows] = useState([]);
  const [listId, setListId] = useState(defaultListId || '');
  const [groupId, setGroupId] = useState(defaultGroupId || '');
  const [busy, setBusy] = useState(false);

  // 每个候选先去后端拉一次情报（封面/名称），拉不到就退化成「待抓取」
  useEffect(() => {
    let alive = true;
    setRows(items.map((it) => ({
      ...it,
      checked: true,
      loading: true,
      name: it.worldId,
      imageUrl: '',
      authorName: '',
      error: ''
    })));
    const jobs = items.map((it) => api.worlds.preview(worldUrl(it.worldId))
      .then((info) => ({ worldId: it.worldId, info }))
      .catch((e) => ({ worldId: it.worldId, error: e.message })));
    Promise.all(jobs).then((results) => {
      if (!alive) return;
      setRows((prev) => prev.map((r) => {
        const hit = results.find((x) => x.worldId === r.worldId);
        if (!hit) return { ...r, loading: false };
        if (hit.error) return { ...r, loading: false, error: hit.error };
        return {
          ...r,
          loading: false,
          name: hit.info?.name || r.worldId,
          imageUrl: hit.info?.imageUrl || '',
          authorName: hit.info?.authorName || '',
          capacity: hit.info?.capacity ?? null,
          description: hit.info?.description || ''
        };
      }));
    });
    return () => { alive = false; };
  }, [items]);

  const groups = (lists.find((l) => l.id === listId)?.groups) || [];
  const checkedCount = rows.filter((r) => r.checked).length;

  const sourceLabel = useMemo(() => {
    const has = new Set(items.map((i) => i.source));
    if (has.size > 1) return '剪贴板 / 浏览器';
    return has.has('browser') ? '浏览器' : '剪贴板';
  }, [items]);

  function toggle(worldId) {
    setRows((prev) => prev.map((r) => (r.worldId === worldId ? { ...r, checked: !r.checked } : r)));
  }

  async function doImport() {
    if (!listId) return showToast('请选择列表', 'error');
    const picked = rows.filter((r) => r.checked);
    if (!picked.length) return showToast('没有选中任何世界', 'error');
    setBusy(true);
    const imported = [];
    const skipped = [];
    for (const r of picked) {
      try {
        const saved = await api.worlds.create({
          listId,
          groupId: groupId || null,
          url: worldUrl(r.worldId),
          // 已经预览到的情报直接带上，避免后端重复抓取
          name: r.name && r.name !== r.worldId ? r.name : '',
          description: r.description || '',
          imageUrl: r.imageUrl || '',
          authorName: r.authorName || '',
          capacity: r.capacity ?? null
        });
        imported.push(saved);
      } catch (e) {
        skipped.push({ worldId: r.worldId, name: r.name, reason: e.message });
      }
    }
    setBusy(false);
    if (imported.length) onImported?.(imported);
    const dupCount = skipped.filter((s) => s.reason.includes('已在')).length;
    if (imported.length) {
      showToast(`已导入 ${imported.length} 个${dupCount ? `（${dupCount} 个已存在）` : ''}`, dupCount && !imported.length ? 'error' : 'info');
      onDismiss?.();
    } else {
      showToast(dupCount ? `这些世界已在目标分组里了` : `导入失败：${skipped[0]?.reason || '未知错误'}`, 'error');
    }
  }

  return (
    <div className="modal-mask capture-mask" onMouseDown={(e) => { if (e.target === e.currentTarget) onDismiss?.(); }}>
      <div className="modal capture-modal">
        <div className="modal-head">
          <h3>
            <Icon name={sourceLabel === '浏览器' ? 'globe' : 'clipboard'} size={16} />
            检测到 {rows.length} 个世界（来自{sourceLabel}）
          </h3>
          <button className="close-x" onClick={onDismiss} title="关闭"><Icon name="close" size={15} /></button>
        </div>

        <p className="hint">要导入到你的收藏吗？可以在下面逐个取消勾选，或改目标分组。</p>

        <div className="cap-list">
          {rows.map((r) => (
            <label className="cap-row" key={r.worldId}>
              <input type="checkbox" checked={r.checked} onChange={() => toggle(r.worldId)} />
              <span className="cap-thumb">
                {r.imageUrl
                  ? <img src={thumbUrl(r.imageUrl, 128)} alt="" loading="lazy"
                         onError={(e) => { e.currentTarget.style.display = 'none'; }} />
                  : r.loading
                    ? <span className="cap-spin" />
                    : <Icon name="globe" size={18} strokeWidth={1.4} />}
              </span>
              <span className="cap-info">
                <span className="cap-name" title={r.name}>{r.loading ? '读取情报中…' : r.name}</span>
                <span className="cap-sub">
                  {r.authorName && <span>{r.authorName}</span>}
                  {r.error ? <span className="err-inline">情报获取失败，仍可导入</span> : <span className="dim">{r.worldId.slice(0, 22)}…</span>}
                </span>
              </span>
              <span className="cap-actions">
                <button
                  type="button"
                  className="icon-btn"
                  title="在 VRChat 里打开"
                  onClick={(e) => {
                    e.preventDefault();
                    const url = vrchatLaunchUrl(r.worldId);
                    if (!url) return showToast('世界 ID 无效', 'error');
                    if (window.electronAPI?.launchVrchat) window.electronAPI.launchVrchat(url);
                    else showToast('仅桌面版支持直接启动 VRChat', 'error');
                  }}
                ><Icon name="play" size={13} /></button>
                <button
                  type="button"
                  className="icon-btn"
                  title="复制链接"
                  onClick={async (e) => { e.preventDefault(); await writeClipboardText(worldUrl(r.worldId)); showToast('链接已复制'); }}
                ><Icon name="copy" size={13} /></button>
              </span>
            </label>
          ))}
        </div>

        <div className="cap-target">
          <label>导入到</label>
          <div className="cap-target-row">
            <Select
              value={listId}
              onChange={(v) => { setListId(v); setGroupId(''); }}
              options={lists.map((l) => ({ value: l.id, label: l.name }))}
              ariaLabel="导入到列表"
              placeholder="选择列表"
            />
            <Select
              value={groupId}
              onChange={setGroupId}
              options={[{ value: '', label: '未分组' }, ...groups.map((g) => ({ value: g.id, label: g.name }))]}
              ariaLabel="导入到子分组"
              placeholder="未分组"
              emptyText="该列表下还没有子分组"
            />
          </div>
        </div>

        <div className="modal-foot">
          <button className="btn" onClick={onDismiss}>忽略</button>
          <button className="btn primary" onClick={doImport} disabled={busy || !checkedCount}>
            {busy ? '导入中…' : `导入 ${checkedCount || ''} 个`}
          </button>
        </div>
      </div>
    </div>
  );
}
