import { useState, useEffect, useRef } from 'react';
import { api } from './api.js';
import Icon from './Icon.jsx';

// 账号管理：查看当前登录 / 换号登录（含 2FA）/ 退出
export default function AccountModal({ onAccountChanged, onOpenFavImport, onClose, showToast }) {
  const [st, setSt] = useState({ loading: true });
  const [mode, setMode] = useState('idle'); // idle | login | 2fa
  const [form, setForm] = useState({ username: '', password: '', code: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const codeRef = useRef(null);

  const refresh = () => api.vrchat.status()
    .then(setSt)
    .catch(() => setSt({ loggedIn: false, networkError: true }))
    .finally(() => setSt((s) => ({ ...s, loading: false })));

  useEffect(() => { refresh(); }, []);
  useEffect(() => { if (mode === '2fa') codeRef.current?.focus(); }, [mode]);

  async function doLogout() {
    await api.vrchat.logout().catch(() => {});
    showToast('已退出 VRChat 登录');
    refresh();
    onAccountChanged?.();
  }

  async function doLogin(e) {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      const r = await api.vrchat.login(form.username, form.password);
      if (r.requiresTwoFactorAuth) {
        setMode('2fa');
        showToast('需要两步验证，验证码已发送');
      } else {
        showToast(`已切换账号：${r.displayName || r.username}`);
        setMode('idle');
        refresh();
        onAccountChanged?.();
      }
    } catch (e2) {
      setError(e2.message);
    } finally {
      setBusy(false);
    }
  }

  async function do2fa(e) {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      await api.vrchat.verify2fa(form.code);
      const s = await api.vrchat.status();
      showToast(`已切换账号：${s.displayName || s.username}`);
      setMode('idle');
      setForm({ username: '', password: '', code: '' });
      setSt(s);
      onAccountChanged?.();
    } catch (e2) {
      setError(e2.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-mask" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal account-modal">
        <div className="modal-head">
          <h3>VRChat 账号</h3>
          <button className="close-x" onClick={onClose} title="关闭"><Icon name="close" size={15} /></button>
        </div>

        {st.loading ? (
          <div className="empty" style={{ padding: '40px 0' }}>检查登录状态…</div>
        ) : st.loggedIn ? (
          <>
            <div className="account-card">
              <div className="avatar">
                {st.avatarUrl
                  ? <img src={st.avatarUrl} alt="" onError={(e) => { e.currentTarget.style.display = 'none'; }} />
                  : <Icon name="user" size={22} />}
              </div>
              <div className="who">
                <div className="name">{st.displayName || st.username}</div>
                <div className="sub">{st.username}</div>
              </div>
              <span className="ok-dot">已登录</span>
            </div>
            <p className="hint">会话保存在本机 data/db.json，密码不落盘。退出后将无法使用站内搜索与收藏导入。</p>
            <div className="modal-foot" style={{ justifyContent: 'space-between' }}>
              <button className="btn" onClick={doLogout}><Icon name="external" size={13} /> 退出登录</button>
              <div style={{ display: 'flex', gap: 10 }}>
                <button className="btn" onClick={() => setMode('login')}><Icon name="refresh" size={13} /> 换个账号</button>
                <button className="btn primary" onClick={onOpenFavImport}><Icon name="download" size={13} /> 导入官方收藏</button>
              </div>
            </div>
          </>
        ) : (
          <form className="login-box" onSubmit={mode === '2fa' ? do2fa : doLogin}>
            {mode !== '2fa' ? (
              <>
                <p className="hint">登录 VRChat 账号以使用站内搜索与官方收藏导入。凭据仅保存在本机。</p>
                <label>VRChat 账号（邮箱或用户名）</label>
                <input value={form.username} onChange={(e) => setForm((p) => ({ ...p, username: e.target.value }))} autoComplete="username" />
                <label>密码</label>
                <input type="password" value={form.password} onChange={(e) => setForm((p) => ({ ...p, password: e.target.value }))} autoComplete="current-password" />
              </>
            ) : (
              <>
                <p className="hint">两步验证已开启，请输入验证码（TOTP / 邮件 / 备用码）。</p>
                <label>验证码</label>
                <input ref={codeRef} value={form.code} onChange={(e) => setForm((p) => ({ ...p, code: e.target.value }))} placeholder="6 位数字或备用码" />
              </>
            )}
            {error && <p className="err">{error}</p>}
            <div className="modal-foot">
              <button type="button" className="btn" onClick={onClose}>取消</button>
              <button
                type="submit"
                className="btn primary"
                disabled={busy || (mode === '2fa' ? !form.code : !form.username || !form.password)}
              >
                {busy ? '请稍候…' : mode === '2fa' ? '验证' : '登录'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
