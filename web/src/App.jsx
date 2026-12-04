import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { api } from './api.js';
import SearchModal from './SearchModal.jsx';
import DetailModal from './DetailModal.jsx';
import ImportModal from './ImportModal.jsx';
import AccountModal from './AccountModal.jsx';
import FavImportModal from './FavImportModal.jsx';
import PromptDialog from './PromptDialog.jsx';
import LogPanel from './LogPanel.jsx';
import Icon from './Icon.jsx';
import { thumbUrl } from './image-utils.js';
import { logAction } from './ui-logger.js';

const SORTS = [
  { key: 'createdAt-desc', label: '最新添加', cmp: (a, b) => b.createdAt.localeCompare(a.createdAt) },
  { key: 'createdAt-asc', label: '最早添加', cmp: (a, b) => a.createdAt.localeCompare(b.createdAt) },
  { key: 'name-asc', label: '名称 A→Z', cmp: (a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN') },
  { key: 'name-desc', label: '名称 Z→A', cmp: (a, b) => b.name.localeCompare(a.name, 'zh-Hans-CN') }
];
const SORT_KEY = 'wc_sort';

const ALL = '__all__';

function fmtDate(iso) {
  try {
    return new Date(iso).toLocaleString('zh-CN', {
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit'
    });
  } catch { return iso; }
}

// 复制文本：优先走 Electron 预加载桥（主进程 clipboard 不受窗口焦点限制），
// 其次 navigator.clipboard，最后 execCommand 兜底
async function copyToClipboard(text) {
  // Electron 环境
  if (window.electronAPI?.copyText) {
    try {
      const r = await window.electronAPI.copyText(text);
      if (r?.ok !== false) return;
    } catch { /* 落到浏览器路径 */ }
  }
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const input = document.createElement('input');
    input.value = text;
    document.body.appendChild(input);
    input.select();
    document.execCommand('copy');
    document.body.removeChild(input);
  }
}

// 生成页码列表：总页数 <= 7 时全显示，否则首尾固定 + 当前页附近，用 '...' 占位
function buildPageList(current, total) {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const pages = new Set([1, total, current, current - 1, current + 1]);
  const list = [...pages].filter((p) => p >= 1 && p <= total).sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i < list.length; i++) {
    if (i > 0 && list[i] - list[i - 1] > 1) out.push('...');
    out.push(list[i]);
  }
  return out;
}

export default function App() {
  const [lists, setLists] = useState([]);
  const [worlds, setWorlds] = useState([]);
  const [activeList, setActiveList] = useState(ALL);
  const [activeGroup, setActiveGroup] = useState(null); // groupId | null(列表根) | ALL
  const [relFilter, setRelFilter] = useState('all'); // all | public | private
  const [sort, setSortState] = useState(() => {
    try { return localStorage.getItem(SORT_KEY) || 'createdAt-desc'; } catch { return 'createdAt-desc'; }
  });
  const [keyword, setKeyword] = useState('');
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState(null);
  const [modal, setModal] = useState(null); // { mode:'add'|'edit', world? }
  const [detailWorld, setDetailWorld] = useState(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [favImportOpen, setFavImportOpen] = useState(false);
  const [logOpen, setLogOpen] = useState(false);
  // 账号信息（侧边栏显示头像 + 游戏内名）
  const [account, setAccount] = useState(null);
  const refreshAccount = useCallback(async () => {
    try { setAccount(await api.vrchat.status()); } catch { setAccount({ loggedIn: false }); }
  }, []);
  useEffect(() => { refreshAccount(); }, [refreshAccount]);
  const toastTimer = useRef(null);

  const setSort = useCallback((key) => {
    setSortState(key);
    try { localStorage.setItem(SORT_KEY, key); } catch { /* ignore */ }
  }, []);

  const showToast = useCallback((msg, type = 'info') => {
    clearTimeout(toastTimer.current);
    setToast({ msg, type });
    toastTimer.current = setTimeout(() => setToast(null), 3200);
  }, []);

  const reload = useCallback(async () => {
    const [ls, ws] = await Promise.all([api.lists.list(), api.worlds.list()]);
    setLists(ls);
    setWorlds(ws);
    setLoading(false);
  }, []);

  useEffect(() => { reload().catch((e) => { showToast(e.message, 'error'); setLoading(false); }); }, [reload]);

  const sortFn = useMemo(() => SORTS.find((s) => s.key === sort)?.cmp, [sort]);
  const activeListObj = useMemo(() => lists.find((l) => l.id === activeList), [lists, activeList]);
  const visibleWorlds = useMemo(() => {
    let arr = worlds;
    if (activeList !== ALL) {
      arr = arr.filter((w) => w.listId === activeList);
      // 子分组过滤：activeGroup 非 null 且非 ALL 时按组过滤
      if (activeGroup && activeGroup !== ALL) {
        arr = arr.filter((w) => (w.groupId || null) === activeGroup);
      }
    }
    if (relFilter !== 'all') {
      arr = arr.filter((w) => (w.releaseStatus || 'public') === relFilter);
    }
    if (keyword.trim()) {
      const k = keyword.trim().toLowerCase();
      arr = arr.filter((w) =>
        [w.name, w.description, w.note, (w.tags || []).join(' '), w.authorName]
          .join(' ').toLowerCase().includes(k)
      );
    }
    return [...arr].sort(sortFn);
  }, [worlds, activeList, activeGroup, relFilter, keyword, sortFn]);

  const listName = (id) => lists.find((l) => l.id === id)?.name || '未知列表';
  const groupName = (gid) => activeListObj?.groups?.find((g) => g.id === gid)?.name || null;

  // 当前视图目标：正在查看的列表 + 分组。收藏/导入/添加都默认落到这里。
  const defaultTargetListId = activeList === ALL ? (lists[0]?.id || '') : activeList;
  const defaultTargetGroupId = activeList === ALL ? '' : (activeGroup || '');

  // ---------- 分页 ----------
  // 每页固定 50 条。之前用无限滚动，数据一多就得一直下拉，找东西很费劲；
  // 改成分页后可以直接跳到目标页，也保证单页 DOM 数量可控（性能）。
  const PAGE_SIZE = 50;
  const [page, setPage] = useState(1);

  // 筛选/排序/列表切换时回到第 1 页
  useEffect(() => {
    setPage(1);
  }, [activeList, activeGroup, relFilter, keyword, sort]);

  const totalPages = Math.max(1, Math.ceil(visibleWorlds.length / PAGE_SIZE));
  // 数据变少导致当前页越界时，回收到最后一页
  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  const pageStart = (page - 1) * PAGE_SIZE;
  const pagedWorlds = useMemo(
    () => visibleWorlds.slice(pageStart, pageStart + PAGE_SIZE),
    [visibleWorlds, pageStart]
  );

  // 翻页后把内容区滚回顶部，否则会停在页面中部
  const contentRef = useRef(null);
  useEffect(() => {
    if (contentRef.current) contentRef.current.scrollTop = 0;
  }, [page]);

  function selectList(id) {
    setActiveList(id);
    setActiveGroup(null); // 切列表回到列表根
  }

  // ---------- 输入/确认弹窗状态（替代 window.prompt / window.confirm） ----------
  const [promptState, setPromptState] = useState(null);
  // promptState: { mode?: 'input'|'confirm', title, label, defaultValue, message, danger, onConfirm }
  const askText = useCallback((opts) => setPromptState({ mode: 'input', ...opts }), []);
  const askConfirm = useCallback((opts) => setPromptState({ mode: 'confirm', confirmText: '删除', danger: true, ...opts }), []);

  async function createList() {
    askText({
      title: '新建列表',
      label: '列表名称',
      onConfirm: async (name) => {
        setPromptState(null);
        try {
          const l = await api.lists.create(name);
          setLists((p) => [...p, l]);
          setActiveList(l.id);
          showToast('列表已创建');
        } catch (e) { showToast(e.message, 'error'); }
      }
    });
  }

  // 新建子分组（在指定列表下）
  async function createGroup(listId) {
    askText({
      title: '新建分组',
      label: '分组名称',
      onConfirm: async (name) => {
        setPromptState(null);
        try {
          const res = await fetch(`/api/lists/${listId}/groups`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name })
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || '创建失败');
          setLists((p) => p.map((x) => (x.id === listId ? { ...x, groups: [...(x.groups || []), data] } : x)));
          setActiveList(listId);
          setActiveGroup(data.id);
          showToast('分组已创建');
        } catch (e) { showToast(e.message, 'error'); }
      }
    });
  }

  // 重新拉列表（导入官方收藏会新建分组，必须刷新 lists 才能看到）
  const refreshLists = useCallback(async () => {
    try {
      const ls = await api.lists.list();
      setLists(ls);
    } catch (e) { showToast(e.message, 'error'); }
  }, [showToast]);

  async function renameList(id) {
    const cur = listName(id);
    askText({
      title: '重命名列表',
      label: '列表名称',
      defaultValue: cur,
      onConfirm: async (name) => {
        setPromptState(null);
        if (name === cur) return;
        try {
          const l = await api.lists.rename(id, name);
          setLists((p) => p.map((x) => (x.id === id ? l : x)));
          showToast('已改名');
        } catch (e) { showToast(e.message, 'error'); }
      }
    });
  }

  async function deleteList(id) {
    const n = worlds.filter((w) => w.listId === id).length;
    askConfirm({
      title: '删除列表',
      message: `删除列表「${listName(id)}」？其下 ${n} 个世界条目将一并删除，不可恢复。`,
      onConfirm: async () => {
        setPromptState(null);
        try {
          await api.lists.remove(id);
          setWorlds((p) => p.filter((w) => w.listId !== id));
          setLists((p) => {
            const next = p.filter((l) => l.id !== id);
            if (activeList === id) setActiveList(next[0] ? next[0].id : ALL);
            return next;
          });
          showToast('列表已删除');
        } catch (e) { showToast(e.message, 'error'); }
      }
    });
  }

  async function deleteWorld(w) {
    askConfirm({
      title: '移除世界',
      message: `从收藏中移除「${w.name}」？`,
      onConfirm: async () => {
        setPromptState(null);
        try {
          await api.worlds.remove(w.id);
          setWorlds((p) => p.filter((x) => x.id !== w.id));
          showToast('已移除');
        } catch (e) { showToast(e.message, 'error'); }
      }
    });
  }

  async function refreshWorld(w) {
    showToast(`正在重新抓取「${w.name}」…`);
    try {
      const nw = await api.worlds.refresh(w.id);
      setWorlds((p) => p.map((x) => (x.id === nw.id ? nw : x)));
      showToast('情报已更新');
    } catch (e) { showToast(e.message, 'error'); }
  }

  return (
    <div className="layout">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-glyph"><Icon name="globe" size={20} strokeWidth={1.6} /></div>
          <div>
            <div className="brand-title">世界藏书馆</div>
            <div className="brand-sub">VRCHAT WORLD COLLECTION</div>
          </div>
        </div>
        <nav className="list-nav">
          <button
            className={`nav-item ${activeList === ALL ? 'active' : ''}`}
            onClick={() => { setActiveList(ALL); setActiveGroup(null); }}
          >
            <span className="nav-main">
              <Icon name="layers" size={15} />
              <span className="label">全部收藏</span>
              <span className="count">{worlds.length}</span>
            </span>
          </button>
          {lists.map((l) => {
            const groups = l.groups || [];
            const listWorlds = worlds.filter((w) => w.listId === l.id);
            const rootCount = listWorlds.filter((w) => !w.groupId).length;
            const expanded = activeList === l.id;
            return (
              <div key={l.id} className="nav-tree">
                <div className={`nav-item ${expanded ? 'active' : ''}`}>
                  <button className="nav-main" onClick={() => selectList(l.id)}>
                    <Icon name="folder" size={15} />
                    <span className="label">{l.name}</span>
                    <span className="count">{listWorlds.length}</span>
                  </button>
                  <span className="nav-actions">
                    <button title="重命名" onClick={() => renameList(l.id)}><Icon name="edit" size={13} /></button>
                    <button title="删除列表" onClick={() => deleteList(l.id)}><Icon name="trash" size={13} /></button>
                  </span>
                </div>
                {expanded && (
                  <div className="nav-subtree">
                    <button
                      className={`nav-subitem ${!activeGroup ? 'active' : ''}`}
                      onClick={() => setActiveGroup(null)}
                    >
                      <span className="label">未分组</span>
                      <span className="count">{rootCount}</span>
                    </button>
                    {groups.map((g) => (
                      <div key={g.id} className={`nav-subitem ${activeGroup === g.id ? 'active' : ''}`}>
                        <button className="nav-submain" onClick={() => setActiveGroup(g.id)}>
                          <span className="label">{g.name}</span>
                          <span className="count">{listWorlds.filter((w) => w.groupId === g.id).length}</span>
                        </button>
                        <span className="nav-actions">
                          <button
                            title="重命名分组"
                            onClick={() => askText({
                              title: '重命名分组',
                              label: '分组名称',
                              defaultValue: g.name,
                              onConfirm: async (name) => {
                                setPromptState(null);
                                if (name === g.name) return;
                                try {
                                  const res = await fetch(`/api/lists/${l.id}/groups/${g.id}`, {
                                    method: 'PATCH', headers: { 'Content-Type': 'application/json' },
                                    body: JSON.stringify({ name })
                                  });
                                  if (!res.ok) {
                                    const err = await res.json().catch(() => ({}));
                                    throw new Error(err.error || '改名失败');
                                  }
                                  setLists((p) => p.map((x) => (x.id === l.id
                                    ? { ...x, groups: (x.groups || []).map((gg) => (gg.id === g.id ? { ...gg, name } : gg)) }
                                    : x)));
                                  showToast('分组已改名');
                                } catch (e) { showToast(e.message, 'error'); }
                              }
                            })}
                          ><Icon name="edit" size={12} /></button>
                          <button
                            title="删除分组（组内世界回落为未分组）"
                            onClick={() => askConfirm({
                              title: '删除分组',
                              message: `删除分组「${g.name}」？组内世界会保留为未分组。`,
                              onConfirm: async () => {
                                setPromptState(null);
                                try {
                                  await fetch(`/api/lists/${l.id}/groups/${g.id}`, { method: 'DELETE' });
                                  setLists((p) => p.map((x) => (x.id === l.id ? { ...x, groups: (x.groups || []).filter((gg) => gg.id !== g.id) } : x)));
                                  setWorlds((p) => p.map((w) => (w.groupId === g.id ? { ...w, groupId: null } : w)));
                                  if (activeGroup === g.id) setActiveGroup(null);
                                  showToast('分组已删除');
                                } catch (e) { showToast(e.message, 'error'); }
                              }
                            })}
                          ><Icon name="trash" size={12} /></button>
                        </span>
                      </div>
                    ))}
                    <button className="nav-subadd" onClick={() => createGroup(l.id)}>
                      <Icon name="plus" size={12} /> 新建分组
                    </button>
                  </div>
                )}
              </div>
            );
          })}
          <button className="nav-add" onClick={createList}><Icon name="plus" size={14} /> 新建列表</button>
        </nav>
        <button className="account-entry" onClick={() => setAccountOpen(true)} title="管理 VRChat 登录">
          <span className="avatar">
            {account?.loggedIn && account.avatarUrl
              ? <img src={account.avatarUrl} alt="" onError={(e) => { e.currentTarget.style.display = 'none'; }} />
              : <Icon name="user" size={16} />}
          </span>
          <span className="who">
            <span className="label">{account?.loggedIn ? (account.displayName || 'VRChat 账号') : 'VRChat 账号'}</span>
            <span className="sub">{account?.loggedIn ? '已登录 · 点击管理' : '点击管理登录'}</span>
          </span>
          <Icon name="external" size={13} className="go" />
        </button>
        <button className="account-entry log-entry" onClick={() => { setLogOpen(true); logAction('打开操作日志面板'); }} title="查看操作日志位置与内容">
          <span className="avatar"><Icon name="note" size={16} /></span>
          <span className="who">
            <span className="label">操作日志</span>
            <span className="sub">查看 / 导出给排查</span>
          </span>
          <Icon name="external" size={13} className="go" />
        </button>
        <div className="sidebar-foot">本地 JSON 存储 · v1<br />v2 规划：VR 显示系统接入</div>
      </aside>

      <main className="main">
        <header className="toolbar">
          <input
            className="search"
            placeholder="搜索名称 / 描述 / 备注 / 标签…"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
          />
          <select value={relFilter} onChange={(e) => setRelFilter(e.target.value)} title="按公开/私有过滤">
            <option value="all">全部</option>
            <option value="public">公开</option>
            <option value="private">私有</option>
          </select>
          <select value={sort} onChange={(e) => setSort(e.target.value)}>
            {SORTS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
          </select>
          <button className="btn" onClick={() => setImportOpen(true)}><Icon name="download" size={14} /> 导入</button>
          <button className="btn" onClick={() => setSearchOpen(true)}><Icon name="search" size={14} /> 搜索 VRChat</button>
          <button className="btn primary" onClick={() => setModal({ mode: 'add' })}>
            <Icon name="plus" size={14} /> 添加世界
          </button>
        </header>

        <div className="content" ref={contentRef}>
          <h2 className="section-title">
            {activeList === ALL
              ? '全部收藏'
              : activeGroup
                ? <>{listName(activeList)} <span className="crumb-sep">›</span> {groupName(activeGroup)}</>
                : listName(activeList)}
            <span className="section-count">
              共 {visibleWorlds.length} 个
              {visibleWorlds.length > PAGE_SIZE && <> · 第 {page}/{totalPages} 页</>}
            </span>
          </h2>

          {loading ? (
            <div className="empty">加载中…</div>
          ) : visibleWorlds.length === 0 ? (
            <div className="empty">
              {keyword ? '没有匹配的世界' : '还没有收藏，点右上角「＋ 添加世界」开始'}
            </div>
          ) : (
            <>
              <div className="grid">
                {pagedWorlds.map((w) => (
                <article className="card" key={w.id}>
                  <div className="cover" onClick={() => setDetailWorld(w)} title="查看详情">
                    {w.imageUrl
                      ? <img src={thumbUrl(w.imageUrl, 256)} alt={w.name} loading="lazy" decoding="async"
                              onError={(e) => {
                                // 缩略图失败时回退原图，再失败就显示占位
                                const img = e.currentTarget;
                                if (!img.dataset.retried) {
                                  img.dataset.retried = '1';
                                  img.src = w.imageUrl;
                                } else {
                                  img.style.display = 'none';
                                }
                              }} />
                      : <span className="cover-placeholder"><Icon name="globe" size={42} strokeWidth={1.4} /></span>}
                  </div>
                  <div className="card-body">
                    <h3 className="card-title clickable" title={w.name} onClick={() => setDetailWorld(w)}>{w.name}</h3>
                    <div className="card-meta">
                      {w.authorName && <span className="m"><Icon name="user" size={12} /> {w.authorName}</span>}
                      {w.capacity && <span className="m"><Icon name="users" size={12} /> ≤{w.capacity}</span>}
                      <span className="m" title={w.createdAt}><Icon name="calendar" size={12} /> {fmtDate(w.createdAt)}</span>
                      <span className={`badge ${w.releaseStatus === 'private' ? 'private' : 'public'}`}>
                        {w.releaseStatus === 'private' ? '私有' : '公开'}
                      </span>
                    </div>
                    {w.description && <p className="card-desc" title={w.description}>{w.description}</p>}
                    {w.note && <p className="card-note">{w.note}</p>}
                    {(w.tags || []).length > 0 && (
                      <div className="tags">
                        {w.tags.map((t, i) => <span className="tag" key={i}>{t}</span>)}
                      </div>
                    )}
                    <div className="card-foot">
                      <span className="badge">{listName(w.listId)}</span>
                      <span className="spacer" />
                      <button className="icon-btn" title="复制世界名" onClick={async () => {
                        await copyToClipboard(w.name);
                        showToast('世界名已复制');
                      }}><Icon name="copy" size={14} /></button>
                      <button className="icon-btn" title="复制作者名" onClick={async () => {
                        if (!w.authorName) return showToast('该世界没有作者信息', 'error');
                        await copyToClipboard(w.authorName);
                        showToast('作者名已复制');
                      }}><Icon name="user" size={14} /></button>
                      <button className="icon-btn" title="编辑" onClick={() => setModal({ mode: 'edit', world: w })}><Icon name="edit" size={14} /></button>
                      <button className="icon-btn" title="重新抓取" onClick={() => refreshWorld(w)}><Icon name="refresh" size={14} /></button>
                      <button className="icon-btn danger" title="移除" onClick={() => deleteWorld(w)}><Icon name="trash" size={14} /></button>
                    </div>
                  </div>
                </article>
              ))}
              </div>

              {/* 分页导航 */}
              {totalPages > 1 && (
                <div className="pager">
                  <button
                    className="pager-btn"
                    disabled={page === 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                  >上一页</button>

                  {/* 页码：最多显示 7 个，当前页居中，首尾用 … 省略 */}
                  <div className="pager-nums">
                    {buildPageList(page, totalPages).map((p, i) =>
                      p === '...' ? (
                        <span key={`e${i}`} className="pager-gap">…</span>
                      ) : (
                        <button
                          key={p}
                          className={`pager-num ${p === page ? 'active' : ''}`}
                          onClick={() => setPage(p)}
                        >{p}</button>
                      )
                    )}
                  </div>

                  <button
                    className="pager-btn"
                    disabled={page === totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  >下一页</button>

                  <span className="pager-jump">
                    跳至
                    <input
                      type="number"
                      min={1}
                      max={totalPages}
                      onKeyDown={(e) => {
                        if (e.key !== 'Enter') return;
                        const v = Number(e.currentTarget.value);
                        if (v >= 1 && v <= totalPages) setPage(v);
                        e.currentTarget.value = '';
                      }}
                      placeholder={String(page)}
                    />
                    页
                  </span>
                  <span className="pager-total">/ {totalPages}</span>
                </div>
              )}
            </>
          )}
        </div>
      </main>

      {detailWorld && (
        <DetailModal
          world={detailWorld}
          listName={listName(detailWorld.listId)}
          onClose={() => setDetailWorld(null)}
          onEdit={() => { setModal({ mode: 'edit', world: detailWorld }); setDetailWorld(null); }}
          showToast={showToast}
        />
      )}

      {modal && (
        <WorldModal
          mode={modal.mode}
          world={modal.world}
          lists={lists}
          defaultListId={defaultTargetListId}
          defaultGroupId={defaultTargetGroupId}
          onClose={() => setModal(null)}
          onSaved={(saved, isEdit) => {
            setWorlds((p) => (isEdit ? p.map((x) => (x.id === saved.id ? saved : x)) : [...p, saved]));
            setModal(null);
            showToast(isEdit ? '已保存修改' : '已添加收藏');
          }}          showToast={showToast}
        />
      )}

      {searchOpen && (
        <SearchModal
          lists={lists}
          defaultListId={defaultTargetListId}
          defaultGroupId={defaultTargetGroupId}
          ownedKeys={new Set(worlds.map((w) => `${w.listId}::${w.groupId || ''}::${w.worldId}`))}
          onClose={() => setSearchOpen(false)}
          onAdded={(w) => setWorlds((p) => [...p, w])}
          showToast={showToast}
        />
      )}

      {importOpen && (
        <ImportModal
          lists={lists}
          defaultListId={defaultTargetListId}
          defaultGroupId={defaultTargetGroupId}
          onClose={() => setImportOpen(false)}
          onImported={(imported) => setWorlds((p) => [...p, ...imported])}
          showToast={showToast}
        />
      )}

      {accountOpen && (
        <AccountModal
          onOpenFavImport={() => { setAccountOpen(false); setFavImportOpen(true); }}
          onClose={() => { setAccountOpen(false); refreshAccount(); }}
          onAccountChanged={refreshAccount}
          showToast={showToast}
        />
      )}

      {favImportOpen && (
        <FavImportModal
          lists={lists}
          defaultListId={activeList === ALL ? lists[0]?.id : activeList}
          onImported={async (ws) => {
            setWorlds((p) => [...p, ...ws]);
            // 关键：导入会在后端新建子分组，必须重拉 lists，否则侧边栏看不到分组
            await refreshLists();
          }}
          onClose={() => setFavImportOpen(false)}
          showToast={showToast}
        />
      )}

      {promptState && (
        <PromptDialog
          mode={promptState.mode || 'input'}
          title={promptState.title}
          label={promptState.label}
          message={promptState.message}
          defaultValue={promptState.defaultValue || ''}
          confirmText={promptState.confirmText}
          danger={promptState.danger}
          onCancel={() => setPromptState(null)}
          onConfirm={(v) => promptState.onConfirm(v)}
        />
      )}

      {logOpen && (
        <LogPanel onClose={() => setLogOpen(false)} showToast={showToast} />
      )}

      {toast && <div className={`toast ${toast.type}`}>{toast.msg}</div>}
    </div>
  );
}

function WorldModal({ mode, world, lists, defaultListId, defaultGroupId = '', onClose, onSaved, showToast }) {
  const isEdit = mode === 'edit';
  const [form, setForm] = useState({
    listId: world?.listId || defaultListId || '',
    groupId: world?.groupId || defaultGroupId || '',
    url: world?.url || '',
    name: world?.name || '',
    description: world?.description || '',
    imageUrl: world?.imageUrl || '',
    note: world?.note || '',
    tags: (world?.tags || []).join(', ')
  });
  const currentGroups = (lists.find((l) => l.id === form.listId)?.groups) || [];
  const [previewing, setPreviewing] = useState(false);
  const [saving, setSaving] = useState(false);
  const set = (k) => (e) => setForm((p) => ({ ...p, [k]: e.target.value }));

  // 切换列表时，若当前分组不属于新列表则清空，避免提交悬空 groupId
  function onListChange(e) {
    const listId = e.target.value;
    const groups = lists.find((l) => l.id === listId)?.groups || [];
    setForm((p) => ({
      ...p,
      listId,
      groupId: groups.some((g) => g.id === p.groupId) ? p.groupId : ''
    }));
  }

  async function doPreview() {
    if (!form.url.trim()) return showToast('请先填写世界链接', 'error');
    setPreviewing(true);
    try {
      const info = await api.worlds.preview(form.url.trim());
      setForm((p) => ({
        ...p,
        name: p.name || info.name || '',
        description: p.description || info.description || '',
        imageUrl: p.imageUrl || info.imageUrl || '',
        url: info.worldUrl || p.url
      }));
      showToast(`抓取成功（来源：${info.source}）`);
    } catch (e) {
      showToast(e.message, 'error');
    } finally {
      setPreviewing(false);
    }
  }

  async function doSave(e) {
    e.preventDefault();
    if (!form.listId) return showToast('请选择列表', 'error');
    if (!form.url.trim()) return showToast('请填写世界链接', 'error');
    setSaving(true);
    try {
      if (isEdit) {
        const saved = await api.worlds.update(world.id, {
          listId: form.listId,
          groupId: form.groupId || null,
          name: form.name,
          description: form.description,
          imageUrl: form.imageUrl,
          note: form.note,
          tags: form.tags.split(/[,，]/).map((s) => s.trim()).filter(Boolean)
        });
        onSaved(saved, true);
      } else {
        const saved = await api.worlds.create({
          listId: form.listId,
          groupId: form.groupId || null,
          url: form.url.trim(),
          name: form.name.trim(),
          description: form.description,
          imageUrl: form.imageUrl,
          note: form.note,
          tags: form.tags.split(/[,，]/).map((s) => s.trim()).filter(Boolean)
        });
        onSaved(saved, false);
      }
    } catch (e2) {
      showToast(e2.message, 'error');
      setSaving(false);
    }
  }

  return (
    <div className="modal-mask" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <form className="modal" onSubmit={doSave}>
        <h3>{isEdit ? `编辑「${world.name}」` : '添加世界'}</h3>

        <label>所属列表</label>
        <select value={form.listId} onChange={onListChange}>
          {lists.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
        </select>

        <label>子分组（可选）</label>
        <select value={form.groupId} onChange={set('groupId')}>
          <option value="">未分组</option>
          {currentGroups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
        </select>

        <label>世界链接 *</label>
        <div className="row">
          <input
            placeholder="https://vrchat.com/world/wrld_xxxx"
            value={form.url}
            onChange={set('url')}
            disabled={isEdit}
          />
          {!isEdit && (
            <button type="button" className="btn" onClick={doPreview} disabled={previewing}>
              {previewing ? '抓取中…' : '抓取情报'}
            </button>
          )}
        </div>
        {!isEdit && <p className="hint">填完链接点「抓取情报」自动补封面 / 描述 / 作者；名称留空保存时也会自动抓取。</p>}

        <label>名称 {isEdit ? '' : '(留空则自动抓取)'}</label>
        <input value={form.name} onChange={set('name')} placeholder="世界名称" />

        <label>封面图 URL</label>
        <input value={form.imageUrl} onChange={set('imageUrl')} placeholder="https://…" />

        <label>描述</label>
        <textarea rows={3} value={form.description} onChange={set('description')} />

        <label>备注</label>
        <textarea rows={2} value={form.note} onChange={set('note')} placeholder="给未来自己的备忘…" />

        <label>标签（逗号分隔，含官方 author_tag 前缀的会原样保留）</label>
        <input value={form.tags} onChange={set('tags')} placeholder="休闲, 音乐, 日系" />

        <div className="modal-foot">
          <button type="button" className="btn" onClick={onClose}>取消</button>
          <button type="submit" className="btn primary" disabled={saving}>
            {saving ? '保存中…' : '保存'}
          </button>
        </div>
      </form>
    </div>
  );
}
