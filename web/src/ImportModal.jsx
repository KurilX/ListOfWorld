import { useState, useCallback } from 'react';
import { api } from './api.js';
import Icon from './Icon.jsx';
import Select from './Select.jsx';
import { readClipboardText } from './clipboard.js';

// 批量导入：粘贴多行世界 URL/ID
export default function ImportModal({ lists, defaultListId, defaultGroupId = '', onClose, onImported, showToast }) {
  const [listId, setListId] = useState(defaultListId || '');
  const [groupId, setGroupId] = useState(defaultGroupId || '');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [pasting, setPasting] = useState(false);

  const lineCount = (text.match(/(?:wrld|world)_[\w-]+/g) || []).length;
  const groups = (lists.find((l) => l.id === listId)?.groups) || [];

  // 一键粘贴剪贴板：VR 里用虚拟键盘 Ctrl+V 很难按，给个按钮直接读系统剪贴板
  const pasteClipboard = useCallback(async () => {
    setPasting(true);
    try {
      const clip = await readClipboardText();
      if (!clip || !clip.trim()) {
        showToast('剪贴板是空的', 'error');
        return;
      }
      const hit = (clip.match(/(?:wrld|world)_[\w-]+/g) || []).length;
      if (!hit) {
        showToast('剪贴板里没有识别到世界链接（wrld_xxx）', 'error');
        return;
      }
      // 追加而不是覆盖：多次复制可以累积成一批
      setText((prev) => (prev.trim() ? `${prev.replace(/\s+$/, '')}\n${clip.trim()}` : clip.trim()));
      showToast(`已粘贴剪贴板内容（识别到 ${hit} 个世界）`);
    } catch (e) {
      showToast(`读取剪贴板失败：${e.message}`, 'error');
    } finally {
      setPasting(false);
    }
  }, [showToast]);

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
        <Select
          value={listId}
          onChange={(v) => { setListId(v); setGroupId(''); }}
          options={lists.map((l) => ({ value: l.id, label: l.name }))}
          placeholder="选择列表"
          ariaLabel="导入到列表"
          emptyText="（还没有列表）"
        />

        <label>导入到子分组（可选）</label>
        <Select
          value={groupId}
          onChange={setGroupId}
          options={[
            { value: '', label: '未分组' },
            ...groups.map((g) => ({ value: g.id, label: g.name }))
          ]}
          placeholder="未分组"
          ariaLabel="导入到子分组"
        />
        {groups.length === 0 && (
          <p className="hint">该列表下还没有子分组，导入后会落在「未分组」。可在左侧列表下点「新建分组」。</p>
        )}

        <div className="label-row">
          <label>世界链接（已识别 {lineCount} 个）</label>
          <button
            type="button"
            className="btn sm"
            onClick={pasteClipboard}
            disabled={pasting}
            title="把系统剪贴板里的内容粘贴进来（VR 下不用按 Ctrl+V）"
          >
            <Icon name="clipboard" size={13} /> {pasting ? '读取中…' : '粘贴剪贴板'}
          </button>
        </div>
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
