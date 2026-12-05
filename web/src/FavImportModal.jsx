import { useState, useEffect } from 'react';
import { api } from './api.js';
import Icon from './Icon.jsx';
import Select from './Select.jsx';

// 一键导入 VRChat 官方收藏夹
export default function FavImportModal({ lists, defaultListId, onImported, onClose, showToast }) {
  const [listId, setListId] = useState(defaultListId || '');
  const [fav, setFav] = useState(null); // { total, groups:[{key,name,count}] }
  const [countErr, setCountErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);

  useEffect(() => {
    api.vrchat.favorites()
      .then(setFav)
      .catch((e) => setCountErr(e.message));
  }, []);
  const count = fav?.total ?? null;

  async function doImport() {
    if (!listId) return showToast('请选择列表', 'error');
    setBusy(true);
    try {
      const r = await api.worlds.importFavorites(listId);
      setResult(r);
      if (r.imported.length) {
        const fresh = await api.worlds.list();
        onImported(fresh.filter((w) => r.imported.some((i) => i.worldId === w.worldId)));
      }
      showToast(`导入完成：成功 ${r.imported.length} / 重复 ${r.duplicates.length} / 失败 ${r.failed.length}`);
    } catch (e) {
      showToast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-mask" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal import-modal">
        <div className="modal-head">
          <h3>导入官方收藏</h3>
          <button className="close-x" onClick={onClose} title="关闭"><Icon name="close" size={15} /></button>
        </div>

        <p className="hint">
          拉取当前 VRChat 账号的官方世界收藏夹（{countErr ? <span className="err-inline">{countErr}</span> : count === null ? '统计中…' : <>共 <b>{count}</b> 个，分布在 {fav.groups.length} 个收藏夹</> }）。
          每个官方收藏夹会导入为所选列表下的一个<b>子分组</b>（同名），逐个抓取全量情报，已收藏的自动跳过。数量多时需要几分钟。
        </p>

        {fav?.groups?.length > 0 && (
          <div className="fav-groups">
            {fav.groups.map((g) => (
              <div className="fav-group" key={g.key}>
                <Icon name="folder" size={13} />
                <span className="gname">{g.name}</span>
                <span className="count">{g.count}</span>
              </div>
            ))}
          </div>
        )}

        <label>导入到列表</label>
        <Select
          value={listId}
          onChange={setListId}
          options={lists.map((l) => ({ value: l.id, label: l.name }))}
          ariaLabel="导入到列表"
          placeholder="选择列表"
        />

        {result && (
          <div className="import-result">
            <div className="ok">成功导入 {result.imported.length} 个</div>
            {result.groups?.length > 0 && (
              <div className="line dim">分组：{result.groups.map((g) => `${g.name}(${g.count})`).join('、')}</div>
            )}
            {result.imported.slice(0, 12).map((i) => (
              <div className="line" key={i.worldId}>· {i.name} {i.releaseStatus === 'private' ? '（私有）' : ''}</div>
            ))}
            {result.imported.length > 12 && <div className="line dim">…等 {result.imported.length} 个</div>}
            {result.duplicates.length > 0 && (
              <>
                <div className="skip">跳过重复 {result.duplicates.length} 个（已在库中）</div>
              </>
            )}
            {result.failed.length > 0 && (
              <>
                <div className="fail">失败 {result.failed.length} 个</div>
                {result.failed.slice(0, 5).map((f) => <div className="line dim" key={f.worldId}>· {f.worldId.slice(0, 28)}…：{f.error.slice(0, 40)}</div>)}
              </>
            )}
          </div>
        )}

        <div className="modal-foot">
          <button className="btn" onClick={onClose}>{result ? '完成' : '取消'}</button>
          <button
            className="btn primary"
            onClick={doImport}
            disabled={busy || !count || countErr}
            title={!count ? '收藏数量统计中或拉取失败' : ''}
          >
            {busy ? '导入中，请勿关闭…' : `导入全部${count ? ` ${count}` : ''} 个`}
          </button>
        </div>
      </div>
    </div>
  );
}
