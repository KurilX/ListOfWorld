import { useEffect, useRef, useState } from 'react';
import Icon from './Icon.jsx';

// 自定义文本输入 / 确认弹窗 —— 替代 window.prompt 与 window.confirm
// 原因：Electron 不支持 window.prompt（抛 "prompt() is not supported."）；
//       window.confirm 是阻塞式原生对话框，在无头/隐藏窗口会挂死，也跟应用风格不统一。
// mode: 'input'（默认）| 'confirm'
export default function PromptDialog({
  title,
  label,
  defaultValue = '',
  confirmText = '确定',
  danger = false,
  mode = 'input',
  message,
  onCancel,
  onConfirm
}) {
  const [value, setValue] = useState(defaultValue);
  const inputRef = useRef(null);

  useEffect(() => {
    if (mode !== 'input') return;
    const el = inputRef.current;
    if (el) {
      el.focus();
      el.select();
    }
  }, [mode]);

  function submit(e) {
    e?.preventDefault();
    if (mode === 'confirm') {
      onConfirm(true);
      return;
    }
    const v = value.trim();
    if (!v) return;
    onConfirm(v);
  }

  return (
    <div className="modal-mask" onMouseDown={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <form className={`modal prompt-dialog ${mode === 'confirm' ? 'confirm-dialog' : ''}`} onSubmit={submit}>
        <div className="modal-head">
          <h3>{title}</h3>
          <button type="button" className="close-x" onClick={onCancel} title="取消">
            <Icon name="close" size={15} />
          </button>
        </div>

        {mode === 'confirm' ? (
          <p className="confirm-message">{message}</p>
        ) : (
          <>
            {label && <label>{label}</label>}
            <input
              ref={inputRef}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Escape') onCancel(); }}
              placeholder="请输入名称"
              maxLength={60}
            />
          </>
        )}

        <div className="modal-foot">
          <button type="button" className="btn" onClick={onCancel}>取消</button>
          <button
            type="submit"
            className={`btn ${danger ? 'danger-solid' : 'primary'}`}
            disabled={mode === 'input' && !value.trim()}
          >
            {confirmText}
          </button>
        </div>
      </form>
    </div>
  );
}
