import { useState, useEffect, useRef } from 'react';
import { api } from './api.js';
import Icon from './Icon.jsx';
import { thumbUrl } from './image-utils.js';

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

export default function SearchModal({ lists, defaultListId, ownedIds = new Set(), onClose, onAdded, showToast }) {
  const [st, setSt] = useState({ loading: true });
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState('relevance');
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [searched, setSearched] = useState(false);
  const [addingId, setAddingId] = useState(null);
  const [listSel, setListSel] = useState({}); // worldId -> listId
  const [login, setLogin] = useState({ username: '', password: '', code: '', need2fa: false, busy: false, error: '' });
  const codeRef = useRef(null);

  useEffect(() => {
    api.vrchat.status()
      .then(setSt)
      .catch(() => setSt({ loggedIn: false, networkError: true }))
      .finally(() => setSt((s) => ({ ...s, loading: false })));
  }, []);

  useEffect(() => {
    if (login.need2fa) codeRef.current?.focus();
  }, [login.need2fa]);

  async function doSearch(q = query, s = sort) {
    if (!st.loggedIn) return;
    setSearching(true);
    try {
      const r = await api.vrchat.search({ search: q.trim(), sort: s, n: 18 });
      setResults(r);
      setSearched(true);
      if (!r.length) showToast('没有匹配的世界');
    } catch (e) {
      showToast(e.message, 'error');
      if (e.message.includes('过期')) setSt({ loggedIn: false });
    } finally {
      setSearching(false);
    }
  }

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
    const listId = listSel[w.worldId] || defaultListId;
    if (!listId) return showToast('请先创建列表', 'error');
    setAddingId(w.worldId);
    try {
      // 透传搜索结果已有的情报字段，收藏后立即有封面/简介，无需再抓
      const saved = await api.worlds.create({
        listId,
        url: w.worldUrl,
        name: w.name,
        description: w.description || '',
        imageUrl: w.imageUrl || '',
        authorName: w.authorName || '',
        capacity: w.capacity ?? null,
        tags: cleanTags(w.tags)
      });
      onAdded(saved);
      showToast(`已收藏「${saved.name}」`);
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

            <div className="search-results">
              {searching && <div className="empty">搜索中…</div>}
              {!searching && !searched && <div className="empty">输入关键词开始搜索<br /><span className="dim">提示：也可以直接粘链接添加，无需登录</span></div>}
              {!searching && searched && results.length === 0 && <div className="empty">没有匹配的世界</div>}
              {!searching && results.map((w) => {
                const exists = ownedIds.has(w.worldId);
                const tags = cleanTags(w.tags);
                return (
                  <div className="result-card" key={w.worldId}>
                    <a
                      className="r-cover"
                      href={w.worldUrl}
                      target="_blank"
                      rel="noreferrer"
                      title="在 VRChat 官网打开"
                      onClick={(e) => {
                        if (window.electronAPI?.openExternal) {
                          e.preventDefault();
                          window.electronAPI.openExternal(w.worldUrl);
                        }
                      }}
                    >
                      {w.imageUrl ? <img src={thumbUrl(w.imageUrl, 256)} alt="" loading="lazy" decoding="async"
                        onError={(e) => {
                          const img = e.currentTarget;
                          if (!img.dataset.retried) { img.dataset.retried = '1'; img.src = w.imageUrl; }
                          else img.style.display = 'none';
                        }} /> : <span className="cover-placeholder"><Icon name="globe" size={30} strokeWidth={1.4} /></span>}
                      {w.occupancy > 0 && <span className="r-live"><Icon name="users" size={11} /> {w.occupancy}</span>}
                    </a>
                    <div className="r-body">
                      <div className="r-name" title={w.name}>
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
                        <div className="tags">
                          {tags.slice(0, 4).map((t, i) => <span className="tag" key={i}>{t}</span>)}
                          {tags.length > 4 && <span className="tag more">+{tags.length - 4}</span>}
                        </div>
                      )}
                    </div>
                    <div className="r-actions">
                      <select
                        value={listSel[w.worldId] || defaultListId || ''}
                        onChange={(e) => setListSel((p) => ({ ...p, [w.worldId]: e.target.value }))}
                      >
                        {lists.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                      </select>
                      <button
                        className="btn primary sm"
                        disabled={addingId === w.worldId || exists}
                        onClick={() => quickAdd(w)}
                      >
                        {exists ? '已收藏' : addingId === w.worldId ? '…' : '收藏'}
                      </button>                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
