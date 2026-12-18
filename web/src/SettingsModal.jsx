import { useEffect, useState } from 'react';
import { api } from './api.js';
import Icon from './Icon.jsx';
import Select from './Select.jsx';

// 设置面板
// ---------------------------------------------------------------------------
// 目前只有「捕获」一组设置：
//   · 总开关 / 剪贴板 / 浏览器地址 三个开关
//   · 捕获后询问 or 直接导入
//   · 落点：跟随当前视图（默认）或固定列表+子分组
// 默认全部开启（用户要求「打开了之后自动捕获并导入当前查看收藏夹子分组，默认打开」）。
export default function SettingsModal({ lists, currentTarget, onClose, onSaved, showToast }) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [cap, setCap] = useState(null);
  const [steamvr, setSteamvr] = useState({ closeWithSteamVR: true });
  const [svrStatus, setSvrStatus] = useState(null);
  const [autoLaunch, setAutoLaunch] = useState(false);
  const [initialAutoLaunch, setInitialAutoLaunch] = useState(false);

  const isElectron = !!window.electronAPI?.isElectron;

  useEffect(() => {
    const tasks = [
      api.settings.get().then((s) => {
        setCap(s.capture);
        setSteamvr(s.steamvr || { closeWithSteamVR: true });
      })
    ];
    if (isElectron && window.electronAPI?.getSteamVrStatus) {
      tasks.push(
        window.electronAPI.getSteamVrStatus()
          .then((st) => {
            setSvrStatus(st);
            const al = Boolean(st?.autoLaunch);
            setAutoLaunch(al);
            setInitialAutoLaunch(al);
          })
          .catch(() => {})
      );
    }
    Promise.all(tasks)
      .catch((e) => { showToast(e.message, 'error'); setCap(null); })
      .finally(() => setLoading(false));
  }, [showToast, isElectron]);

  function patch(p) {
    setCap((prev) => ({ ...prev, ...p }));
  }

  async function save() {
    setSaving(true);
    try {
      const r = await api.settings.update({ capture: cap, steamvr });
      setCap(r.capture);
      if (r.steamvr) setSteamvr(r.steamvr);
      // 把设置同步给主进程：它据此启动/停止剪贴板与浏览器监听，以及 SteamVR 退出监听
      if (window.electronAPI?.applyCaptureSettings) {
        await window.electronAPI.applyCaptureSettings(r.capture).catch(() => {});
      }
      if (window.electronAPI?.applySteamVrSettings && r.steamvr) {
        await window.electronAPI.applySteamVrSettings(r.steamvr).catch(() => {});
      }
      if (isElectron && window.electronAPI?.setSteamVrAutoLaunch && autoLaunch !== initialAutoLaunch) {
        const res = await window.electronAPI.setSteamVrAutoLaunch(autoLaunch);
        if (!res?.ok) {
          showToast(res?.error || '更新 SteamVR 自启配置失败', 'error');
          setSaving(false);
          return;
        }
        setInitialAutoLaunch(autoLaunch);
      }
      onSaved?.(r.capture);
      showToast('设置已保存');
      onClose?.();
    } catch (e) {
      showToast(e.message, 'error');
    } finally {
      setSaving(false);
    }
  }

  const fixedListId = cap?.listId || currentTarget?.listId || lists[0]?.id || '';
  const fixedGroups = (lists.find((l) => l.id === fixedListId)?.groups) || [];

  return (
    <div className="modal-mask" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose?.(); }}>
      <div className="modal settings-modal">
        <div className="modal-head">
          <h3>设置</h3>
          <button className="close-x" onClick={onClose} title="关闭"><Icon name="close" size={15} /></button>
        </div>

        {loading || !cap ? (
          <div className="empty" style={{ padding: '32px 0' }}>读取设置…</div>
        ) : (
          <>
            <section className="set-group">
              <h4><Icon name="globe" size={14} /> 自动捕获世界</h4>
              <p className="hint">
                复制了世界链接、或在浏览器里打开了 VRChat 世界详情页时，自动识别并询问是否导入。
                捕获默认开启；关掉总开关后完全静默。
              </p>

              <Row
                label="启用自动捕获"
                desc="总开关。关闭后不再监听剪贴板与浏览器。"
                checked={cap.enabled}
                onChange={(v) => patch({ enabled: v })}
              />
              <Row
                label="监听剪贴板"
                desc="复制的文本里出现世界链接（vrchat.com/world/… 或 wrld_xxx）时提示导入。"
                checked={cap.clipboard}
                disabled={!cap.enabled}
                onChange={(v) => patch({ clipboard: v })}
              />
              <Row
                label="监听浏览器地址栏"
                desc="在浏览器里打开 VRChat 世界页时提示导入（仅桌面版；需读取浏览器窗口标题栏地址）。"
                checked={cap.browser}
                disabled={!cap.enabled || !isElectron}
                onChange={(v) => patch({ browser: v })}
                note={isElectron ? '读取本机浏览器的地址栏，不会上传任何内容。' : '浏览器版无法读取其它程序窗口，此项仅桌面版可用。'}
              />
              <Row
                label="捕获后直接导入"
                desc="不再弹窗询问，直接收进目标分组（重复的自动跳过）。"
                checked={cap.autoImport}
                disabled={!cap.enabled}
                onChange={(v) => patch({ autoImport: v })}
              />
            </section>

            <section className="set-group">
              <h4><Icon name="folder" size={14} /> 导入落点</h4>
              <Row
                label="跟随当前查看的收藏夹 / 子分组"
                desc="推荐开启：你正在看哪个分组，捕获到的世界就落到哪里。"
                checked={cap.followView !== false}
                disabled={!cap.enabled}
                onChange={(v) => patch({ followView: v })}
              />
              {cap.followView === false && (
                <div className="set-fixed">
                  <label>固定落点</label>
                  <div className="cap-target-row">
                    <Select
                      value={fixedListId}
                      onChange={(v) => patch({ listId: v, groupId: null })}
                      options={lists.map((l) => ({ value: l.id, label: l.name }))}
                      ariaLabel="固定导入列表"
                      placeholder="选择列表"
                    />
                    <Select
                      value={cap.groupId || ''}
                      onChange={(v) => patch({ groupId: v || null })}
                      options={[{ value: '', label: '未分组' }, ...fixedGroups.map((g) => ({ value: g.id, label: g.name }))]}
                      ariaLabel="固定导入子分组"
                      placeholder="未分组"
                      emptyText="该列表下还没有子分组"
                    />
                  </div>
                </div>
              )}
            </section>

            <section className="set-group">
              <h4><Icon name="play" size={14} /> SteamVR 联动</h4>
              <p className="hint">
                像 VRCVideoCacher 一样挂载到 SteamVR 覆盖应用列表：启动 SteamVR 时自动打开，退出 SteamVR 时自动关闭。
              </p>

              <Row
                label="随 SteamVR 自动启动"
                desc="向 SteamVR 注册启动清单，可在 SteamVR 设置 → 启动/关闭 中同步管理。"
                checked={autoLaunch}
                disabled={!isElectron || !svrStatus?.installed || svrStatus?.isPackaged === false}
                onChange={setAutoLaunch}
                note={
                  !isElectron
                    ? '此项仅桌面版可用。'
                    : !svrStatus?.installed
                      ? '未检测到本机 SteamVR 配置（请先安装并至少运行一次 SteamVR）。'
                      : svrStatus?.isPackaged === false
                        ? '开发模式（electron:dev）禁用注册，请在打包安装版中切换。'
                        : undefined
                }
              />
              <Row
                label="退出 SteamVR 时自动关闭"
                desc="由 SteamVR 拉起（--close-with-steamvr）后，检测到 SteamVR 退出时自动退出本程序。"
                checked={steamvr.closeWithSteamVR !== false}
                disabled={!isElectron}
                onChange={(v) => setSteamvr((prev) => ({ ...prev, closeWithSteamVR: v }))}
              />
            </section>

            {!isElectron && (
              <p className="hint warn-hint">
                当前是浏览器版本：剪贴板监听需要窗口保持聚焦，浏览器地址栏捕获不可用。桌面版（Electron）下两者都由主进程处理。
              </p>
            )}
          </>
        )}

        <div className="modal-foot">
          <button className="btn" onClick={onClose}>取消</button>
          <button className="btn primary" onClick={save} disabled={saving || loading || !cap}>
            {saving ? '保存中…' : '保存'}
          </button>
        </div>
      </div>
    </div>
  );
}

function Row({ label, desc, checked, onChange, disabled = false, note }) {
  return (
    <button
      type="button"
      className={`set-row ${disabled ? 'disabled' : ''} ${checked ? 'on' : ''}`}
      onClick={() => !disabled && onChange(!checked)}
      aria-pressed={checked}
      disabled={disabled}
    >
      <span className="set-text">
        <span className="set-label">{label}</span>
        {desc && <span className="set-desc">{desc}</span>}
        {note && <span className="set-note">{note}</span>}
      </span>
      <span className={`switch ${checked ? 'on' : ''}`} aria-hidden="true"><span className="knob" /></span>
    </button>
  );
}
