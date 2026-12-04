import { useState } from 'react';
import { api } from './api.js';
import Icon from './Icon.jsx';

// 批量导入：粘贴多行世界 URL/ID
export default function ImportModal({ lists, defaultListId, defaultGroupId = '', onClose, onImported, showToast }) {
  const [listId, setListId] = useState(defaultListId || '');
  const [groupId, setGroupId] = useState(defaultGroupId || '');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);

  const lineCount = (text.match(/(?:wrld|world)_[\w-]+/g) || []).length;

  async function doImport() {
    if (!listId) return showToast('请选择列表', 'error');
    if (!text.trim()) return showToast('请粘贴至少一行链接', 'error');
    setBusy(true);
    setResult(null);
    try {
      const r = await api.worlds.importBulk(listId, text, groupId || null);
      setResult(r);
      if (r.imported.length) {
        // 拉取最新数据以保证顺序一致（后端批量写入）
        const fresh = await api.worlds.list();
        onImported(fresh.filter((w) => r.imported.some((i) => i.worldId === w.worldId)));
        showToast(`导入完成：成功 ${r.imported.length} / 重复 ${r.duplicates.length} / 失败 ${r.failed.length}`);
      } else {
        showToast(`没有新增：重复 ${r.duplicates.length} / 失败 ${r.failed.length}`);
      }
    } catch (e) {
      showToast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-mask" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal import-modal">
        <h3>批量导入世界</h3>
        <p className="hint">每行一个世界链接（或 wrld_ ID），自动抓取名称/封面/简介等情报，已收藏的自动跳过。也支持直接粘贴带文字的整段内容，会自动提取其中的链接。</p>

        <label>导入到列表</label>
        <select value={listId} onChange={(e) => { setListId(e.target.value); setGroupId(''); }}>
          {lists.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
        </select>

        <label>导入到子分组（可选）</label>
        <select value={groupId} onChange={(e) => setGroupId(e.target.value)}>
          <option value="">未分组</option>
          {((lists.find((l) => l.id === listId)?.groups) || []).map((g) => (
            <option key={g.id} value={g.id}>{g.name}</option>
          ))}
        </select>

        <label>世界链接（已识别 {lineCount} 个）</label>
        <textarea
          rows={9}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={'https://vrchat.com/world/wrld_xxxx\nhttps://vrchat.com/world/wrld_yyyy\nwrld_zzzz'}
          className="mono"
        />

        {result && (
          <div className="import-result">
            <div className="ok">成功导入 {result.imported.length} 个</div>
            {result.imported.map((i) => (
              <div className="line" key={i.worldId}>· {i.name} {i.releaseStatus === 'private' ? '（私有）' : ''}</div>
            ))}
            {result.duplicates.length > 0 && (
              <>
                <div className="skip">跳过重复 {result.duplicates.length} 个</div>
                {result.duplicates.map((d) => <div className="line dim" key={d.worldId}>· {d.name}</div>)}
              </>
            )}
            {result.failed.length > 0 && (
              <>
                <div className="fail">失败 {result.failed.length} 个</div>
                {result.failed.map((f) => <div className="line dim" key={f.worldId}>· {f.worldId.slice(0, 28)}…：{f.error.slice(0, 40)}</div>)}
              </>
            )}
          </div>
        )}

        <div className="modal-foot">
          <button className="btn" onClick={onClose}>{result ? '完成' : '取消'}</button>
          <button className="btn primary" onClick={doImport} disabled={busy || !lineCount}>
            {busy ? `导入中…（已识别 ${lineCount} 个）` : `导入 ${lineCount || ''} 个`}
          </button>
        </div>
      </div>
    </div>
  );
}
