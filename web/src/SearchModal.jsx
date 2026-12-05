import { useState, useEffect, useRef, useCallback } from 'react';
import { api } from './api.js';
import Icon from './Icon.jsx';
import Select from './Select.jsx';
import { thumbUrl } from './image-utils.js';
import { openInVrchat } from './world-link.js';

const SORTS = [
  { key: 'relevance', label: '相关度' },
  { key: 'popularity', label: '热门(收藏)' },
  { key: 'heat', label: '热度(在线)' },
  { key: 'shuffle', label: '随机' },
  { key: 'publicationDate', label: '发布日期' },
  { key: 'updated', label: '更新日期' }
];

// 官方 tags 清洗：author_tag_xxx → xxx；过滤 admin_*/system_* 内部标签
function cleanTags(rawTags) {
  return (rawTags || [])
    .filter((t) => !t.startsWith('admin_') && !t.startsWith('system_'))
    .map((t) => (t.startsWith('author_tag_') ? t.slice('author_tag_'.length) : t))
    .map((t) => t.trim())
    .filter(Boolean);
}

export default function SearchModal({
  lists,
  defaultListId,
  defaultGroupId = '',
  ownedKeys = new Set(), // Set of `${listId}::${groupId||''}::${worldId}`
  onClose,
  onAdded,
  showToast
}) {
  const [st, setSt] = useState({ loading: true });
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState('relevance');
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [searched, setSearched] = useState(false);
  const [addingId, setAddingId] = useState(null);
  const [listSel, setListSel] = useState({});   // worldId -> listId
  const [groupSel, setGroupSel] = useState({}); // worldId -> groupId
  const [detail, setDetail] = useState(null);   // 详情弹窗的世界对象
  // 详情弹窗自己的目标列表/分组（与卡片行内选择独立）
  const [detailList, setDetailList] = useState('');
  const [detailGroup, setDetailGroup] = useState('');
  // 无限下滚：累计结果 + 是否到底
  const [loadingMore, setLoadingMore] = useState(false);
  const [reachedEnd, setReachedEnd] = useState(false);
  const [lastQuery, setLastQuery] = useState('');
  const resultsRef = useRef(null);
  const sentinelRef = useRef(null);
  const [login, setLogin] = useState({ username: '', password: '', code: '', need2fa: false, busy: false, error: '' });
  const codeRef = useRef(null);

  const PAGE_N = 18; // 每次拉取条数

  // 默认目标：当前视图中正在查看的列表 + 分组
  const pickList = (worldId) => listSel[worldId] || defaultListId || lists[0]?.id || '';
  const pickGroup = (worldId) =>
    (worldId in groupSel ? groupSel[worldId] : defaultGroupId) || '';

  const groupsOf = (listId) => (lists.find((l) => l.id === listId)?.groups) || [];
  const groupName = (listId, gid) => groupsOf(listId).find((g) => g.id === gid)?.name || '未分组';

  useEffect(() => {
    api.vrchat.status()
      .then(setSt)
      .catch(() => setSt({ loggedIn: false, networkError: true }))
      .finally(() => setSt((s) => ({ ...s, loading: false })));
  }, []);

  useEffect(() => {
    if (login.need2fa) codeRef.current?.focus();
  }, [login.need2fa]);

  // 首次搜索：重置列表
  async function doSearch(q = query, s = sort) {
    if (!st.loggedIn) return;
    setSearching(true);
    setReachedEnd(false);
    setLastQuery(q.trim());
    try {
      const r = await api.vrchat.search({ search: q.trim(), sort: s, n: PAGE_N, offset: 0 });
      setResults(r);
      setSearched(true);
      if (!r.length) {
        setReachedEnd(true);
        showToast('没有匹配的世界');
      } else if (r.length < PAGE_N) {
        setReachedEnd(true);
      }
    } catch (e) {
      showToast(e.message, 'error');
      if (e.message.includes('过期')) setSt({ loggedIn: false });
    } finally {
      setSearching(false);
    }
  }

  // 追加下一页（无限下滚）
  const loadMore = useCallback(async () => {
    if (loadingMore || reachedEnd || !lastQuery && !query.trim()) return;
    if (!st.loggedIn) return;
    setLoadingMore(true);
    try {
      const q = (lastQuery || query).trim();
      const r = await api.vrchat.search({ search: q, sort, n: PAGE_N, offset: results.length });
      if (!r.length) {
        setReachedEnd(true);
      } else {
        // 去重后追加（VRChat 分页偶有重复）
        setResults((prev) => {
          const seen = new Set(prev.map((w) => w.worldId));
          const fresh = r.filter((w) => !seen.has(w.worldId));
          return [...prev, ...fresh];
        });
        if (r.length < PAGE_N) setReachedEnd(true);
      }
    } catch (e) {
      showToast(e.message, 'error');
    } finally {
      setLoadingMore(false);
    }
  }, [loadingMore, reachedEnd, results.length, lastQuery, query, sort, st.loggedIn, showToast]);

  // 触底自动加载
  useEffect(() => {
    const el = sentinelRef.current;
    const root = resultsRef.current;
    if (!el || !root || reachedEnd || searching) return;
    const io = new IntersectionObserver(
      (entries) => { if (entries[0].isIntersecting) loadMore(); },
      { root, rootMargin: '300px' }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [loadMore, reachedEnd, searching, results.length]);

  // 打开详情：初始化其目标列表/分组为当前视图默认值
  function openDetail(w) {
    setDetail(w);
    setDetailList(pickList(w.worldId));
    setDetailGroup(pickGroup(w.worldId));
  }

  // 是否还有更多（未到底即可继续加载）
  const hasMore = searched && !reachedEnd;

  async function doLogin(e) {
    e.preventDefault();
    setLogin((p) => ({ ...p, busy: true, error: '' }));
    try {
      const r = await api.vrchat.login(login.username, login.password);
      if (r.requiresTwoFactorAuth) {
        setLogin((p) => ({ ...p, need2fa: true, busy: false }));
      } else {
        setSt({ loggedIn: true, username: r.username, displayName: r.displayName });
        showToast(`已登录：${r.displayName || r.username}`);
      }
    } catch (e2) {
      setLogin((p) => ({ ...p, error: e2.message, busy: false }));
    }
  }

  async function do2fa(e) {
    e.preventDefault();
    setLogin((p) => ({ ...p, busy: true, error: '' }));
    try {
      await api.vrchat.verify2fa(login.code);
      const s = await api.vrchat.status();
      setSt(s);
      showToast(`已登录：${s.displayName || s.username}`);
    } catch (e2) {
      setLogin((p) => ({ ...p, error: e2.message, busy: false }));
    }
  }

  async function doLogout() {
    await api.vrchat.logout().catch(() => {});
    setSt({ loggedIn: false });
    setResults([]);
    setSearched(false);
    showToast('已退出 VRChat 登录');
  }

  async function quickAdd(w) {
    const listId = pickList(w.worldId);
    const groupId = pickGroup(w.worldId);
    if (!listId) return showToast('请先创建列表', 'error');
    setAddingId(w.worldId);
    try {
      // 透传搜索结果已有的情报字段，收藏后立即有封面/简介，无需再抓
      const saved = await api.worlds.create({
        listId,
        groupId: groupId || null,
        url: w.worldUrl,
        name: w.name,
        description: w.description || '',
        imageUrl: w.imageUrl || '',
        authorName: w.authorName || '',
        capacity: w.capacity ?? null,
        tags: cleanTags(w.tags)
      });
      onAdded(saved);
      const gName = groupId ? ` › ${groupName(listId, groupId)}` : '';
      showToast(`已收藏到「${lists.find((l) => l.id === listId)?.name || ''}${gName}」`);
    } catch (e) {
      showToast(e.message, 'error');
    } finally {
      setAddingId(null);
    }
  }

  return (
    <div className="modal-mask" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal search-modal">
        <div className="modal-head">
          <h3>搜索 VRChat 世界</h3>
          <div className="vrchat-account">
            {st.loading ? <span className="dim">检查登录状态…</span>
              : st.loggedIn ? (
                <>
                  <span className="ok-dot">{st.displayName || st.username}</span>
                  <button className="link" onClick={doLogout}>退出</button>
                </>
              ) : (
                <span className="dim">未登录（搜索需 VRChat 账号）</span>
              )}
          </div>
        </div>

        {!st.loading && !st.loggedIn && (
          <form className="login-box" onSubmit={login.need2fa ? do2fa : doLogin}>
            {!login.need2fa ? (
              <>
                <p className="hint">VRChat 的世界搜索接口需要账号凭证（单世界详情才匿名开放）。凭据仅保存在本机 data/db.json，用于本站调用搜索。</p>
                <label>VRChat 账号（邮箱或用户名）</label>
                <input value={login.username} onChange={(e) => setLogin((p) => ({ ...p, username: e.target.value }))} autoComplete="username" />
                <label>密码</label>
                <input type="password" value={login.password} onChange={(e) => setLogin((p) => ({ ...p, password: e.target.value }))} autoComplete="current-password" />
              </>
            ) : (
              <>
                <p className="hint">你的账号开启了两步验证，请输入验证码（TOTP / 邮件 / 备用码）。</p>
                <label>验证码</label>
                <input ref={codeRef} value={login.code} onChange={(e) => setLogin((p) => ({ ...p, code: e.target.value }))} placeholder="6 位数字或备用码" />
              </>
            )}
            {login.error && <p className="err">{login.error}</p>}
            <div className="modal-foot">
              <button type="button" className="btn" onClick={onClose}>取消</button>
              <button type="submit" className="btn primary" disabled={login.busy || (login.need2fa ? !login.code : !login.username || !login.password)}>
                {login.busy ? '请稍候…' : login.need2fa ? '验证' : '登录并搜索'}
              </button>
            </div>
          </form>
        )}

        {st.loggedIn && (
          <>
            <form
              className="search-bar"
              onSubmit={(e) => { e.preventDefault(); doSearch(); }}
            >
              <input
                autoFocus
                placeholder="输入关键词搜索世界，如：music、club、日本…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              <select value={sort} onChange={(e) => { setSort(e.target.value); if (query.trim()) doSearch(query, e.target.value); }}>
                {SORTS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
              </select>
              <button className="btn primary" disabled={searching}>{searching ? '搜索中…' : '搜索'}</button>
            </form>

            <div className="search-results" ref={resultsRef}>
              {searching && <div className="empty">搜索中…</div>}
              {!searching && !searched && <div className="empty">输入关键词开始搜索<br /><span className="dim">提示：也可以直接粘链接添加，无需登录</span></div>}
              {!searching && searched && results.length === 0 && <div className="empty">没有匹配的世界</div>}
              {!searching && results.map((w) => {
                const curList = pickList(w.worldId);
                const curGroup = pickGroup(w.worldId);
                const exists = ownedKeys.has(`${curList}::${curGroup}::${w.worldId}`);
                const tags = cleanTags(w.tags);
                return (
                  <div className="result-card" key={w.worldId}>
                    <div
                      className="r-cover"
                      role="button"
                      tabIndex={0}
                      title="查看详情"
                      onClick={() => openDetail(w)}
                      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') openDetail(w); }}
                    >
                      {w.imageUrl ? <img src={thumbUrl(w.imageUrl, 256)} alt="" loading="lazy" decoding="async"
                        onError={(e) => {
                          const img = e.currentTarget;
                          if (!img.dataset.retried) { img.dataset.retried = '1'; img.src = w.imageUrl; }
                          else img.style.display = 'none';
                        }} /> : <span className="cover-placeholder"><Icon name="globe" size={30} strokeWidth={1.4} /></span>}
                      {w.occupancy > 0 && <span className="r-live"><Icon name="users" size={11} /> {w.occupancy}</span>}
                    </div>
                    <div className="r-body">
                      <div className="r-name clickable" title={`${w.name}（点击查看详情）`} onClick={() => openDetail(w)}>
                        {w.name}
                        {w.labs && <span className="tag labs">Labs</span>}
                      </div>
                      <div className="r-meta">
                        {w.authorName && <span className="m"><Icon name="user" size={12} /> {w.authorName}</span>}
                        {w.capacity && <span className="m"><Icon name="users" size={12} /> ≤{w.capacity}</span>}
                        {w.releaseStatus === 'private' && <span className="badge private">私有</span>}
                      </div>
                      {w.description && <div className="r-desc" title={w.description}>{w.description}</div>}
                      {tags.length > 0 && (
                        <div className="tags r-tags">
                          {tags.slice(0, 3).map((t, i) => <span className="tag" key={i}>{t}</span>)}
                          {tags.length > 3 && <span className="tag more">+{tags.length - 3}</span>}
                        </div>
                      )}
                    </div>
                    <div className="r-actions">
                      <Select
                        value={curList}
                        onChange={(v) => {
                          setListSel((p) => ({ ...p, [w.worldId]: v }));
                          // 切列表后原分组可能不属于新列表，重置为空
                          setGroupSel((p) => ({ ...p, [w.worldId]: '' }));
                        }}
                        options={lists.map((l) => ({ value: l.id, label: l.name }))}
                        ariaLabel="收藏到列表"
                        className="sel-sm"
                      />
                      {groupsOf(curList).length > 0 && (
                        <Select
                          className="sel-sm sel-group"
                          value={curGroup}
                          onChange={(v) => setGroupSel((p) => ({ ...p, [w.worldId]: v }))}
                          options={[{ value: '', label: '未分组' }, ...groupsOf(curList).map((g) => ({ value: g.id, label: g.name }))]}
                          ariaLabel="收藏到子分组"
                        />
                      )}
                      <button
                        className="btn primary sm"
                        disabled={addingId === w.worldId || exists}
                        onClick={() => quickAdd(w)}
                        title={exists ? '该分组下已收藏' : '收藏到上方列表/分组'}
                      >
                        {exists ? '已收藏' : addingId === w.worldId ? '…' : '收藏'}
                      </button>
                    </div>
                  </div>
                );
              })}
              {/* 无限下滚哨兵 + 到底提示 */}
              {searched && !searching && (
                reachedEnd && results.length > 0
                  ? <div className="results-end">已经到底了 · 共 {results.length} 个结果</div>
                  : hasMore
                    ? <div ref={sentinelRef} className="results-more">{loadingMore ? '加载中…' : '向下滚动加载更多'}</div>
                    : null
              )}
            </div>
          </>
        )}
      </div>

      {/* 世界详情（搜索场景）：完整信息 + 逐项收藏 */}
      {detail && (
        <div className="modal-mask search-detail-mask" onMouseDown={(e) => { if (e.target === e.currentTarget) setDetail(null); }}>
          <div className="modal search-detail">
            {/* 封面固定，不随内容滚动 */}
            <div className="sd-cover">
              {detail.imageUrl
                ? <img src={detail.imageUrl} alt={detail.name}
                       onError={(e) => { e.currentTarget.style.display = 'none'; }} />
                : <span className="cover-placeholder"><Icon name="globe" size={48} strokeWidth={1.3} /></span>}
              <button className="sd-close-float" onClick={() => setDetail(null)} title="关闭">
                <Icon name="close" size={15} />
              </button>
            </div>
            <div className="sd-head">
              <h3>{detail.name}</h3>
            </div>
            <div className="sd-scroll">
              <div className="sd-meta">
              {detail.authorName && <span className="m"><Icon name="user" size={13} /> {detail.authorName}</span>}
              {detail.capacity && <span className="m"><Icon name="users" size={13} /> 容量 ≤{detail.capacity}</span>}
              {detail.occupancy > 0 && <span className="m live"><Icon name="users" size={13} /> 在线 {detail.occupancy}</span>}
              <span className={`badge ${detail.releaseStatus === 'private' ? 'private' : 'public'}`}>
                {detail.releaseStatus === 'private' ? '私有' : '公开'}
              </span>
              {detail.labs && <span className="badge">Labs</span>}
            </div>
            <div className="sd-url">
              <input readOnly value={detail.worldUrl} onFocus={(e) => e.target.select()} />
              <button className="btn sm" onClick={async () => {
                try {
                  if (window.electronAPI?.copyText) {
                    const r = await window.electronAPI.copyText(detail.worldUrl);
                    if (r?.ok === false) throw new Error(r.error);
                  } else {
                    await navigator.clipboard.writeText(detail.worldUrl);
                  }
                  showToast('链接已复制');
                } catch { showToast('复制失败', 'error'); }
              }}><Icon name="copy" size={13} /> 复制</button>
              <button className="btn sm" title="用 vrchat:// 协议直接进这个世界"
                onClick={async () => {
                  const r = await openInVrchat(detail.worldId);
                  if (r.ok) showToast(r.browser ? '正在唤起 VRChat…' : '已唤起 VRChat');
                  else showToast(`唤起失败：${r.error}`, 'error');
                }}><Icon name="play" size={13} /> 在 VRChat 中打开</button>
              <a className="btn sm" href={detail.worldUrl} target="_blank" rel="noreferrer"
                 onClick={(e) => {
                   if (window.electronAPI?.openExternal) {
                     e.preventDefault();
                     window.electronAPI.openExternal(detail.worldUrl);
                   }
                 }}><Icon name="external" size={13} /> 打开</a>
            </div>
            <div className="sd-body">
              <label>简介</label>
              <p>{detail.description || '（无简介）'}</p>
              <label>标签（{cleanTags(detail.tags).length}）</label>
              <div className="tags">
                {cleanTags(detail.tags).length
                  ? cleanTags(detail.tags).map((t, i) => <span className="tag" key={i}>{t}</span>)
                  : <span className="dim">（无标签）</span>}
              </div>
            </div>

            {/* 目标列表 / 子分组：默认当前视图，可在此修改 */}
            <div className="sd-target">
              <label>收藏到</label>
              <div className="sd-target-row">
                <Select
                  value={detailList}
                  onChange={(v) => {
                    setDetailList(v);
                    setDetailGroup(''); // 切列表后原分组可能不适用
                  }}
                  options={lists.map((l) => ({ value: l.id, label: l.name }))}
                  ariaLabel="收藏到列表"
                />
                {groupsOf(detailList).length > 0 && (
                  <Select
                    className="sel-group"
                    value={detailGroup}
                    onChange={setDetailGroup}
                    options={[{ value: '', label: '未分组' }, ...groupsOf(detailList).map((g) => ({ value: g.id, label: g.name }))]}
                    ariaLabel="收藏到子分组"
                  />
                )}
              </div>
            </div>
            </div>{/* /sd-scroll */}

            <div className="modal-foot">
              <button className="btn" onClick={() => setDetail(null)}>关闭</button>
              <button
                className="btn primary"
                disabled={addingId === detail.worldId}
                onClick={async () => {
                  const listId = detailList || pickList(detail.worldId);
                  const groupId = detailGroup || '';
                  if (!listId) return showToast('请先创建列表', 'error');
                  setAddingId(detail.worldId);
                  try {
                    const saved = await api.worlds.create({
                      listId,
                      groupId: groupId || null,
                      url: detail.worldUrl,
                      name: detail.name,
                      description: detail.description || '',
                      imageUrl: detail.imageUrl || '',
                      authorName: detail.authorName || '',
                      capacity: detail.capacity ?? null,
                      tags: cleanTags(detail.tags)
                    });
                    onAdded(saved);
                    const ln = lists.find((l) => l.id === listId)?.name || '';
                    const gn = groupId ? ` › ${groupName(listId, groupId)}` : '';
                    showToast(`已收藏到「${ln}${gn}」`);
                    setDetail(null);
                  } catch (e) {
                    showToast(e.message, 'error');
                  } finally {
                    setAddingId(null);
                  }
                }}
              ><Icon name="plus" size={13} /> 收藏到「{lists.find((l) => l.id === detailList)?.name || '选择列表'}{detailGroup ? ` › ${groupName(detailList, detailGroup)}` : ''}」</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
