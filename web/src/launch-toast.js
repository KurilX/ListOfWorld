// 统一的「在 VRChat 中打开」提示语：根据投递方式给出准确反馈
// via: pipe（直接投递给运行中的客户端）/ launcher（launch.exe + attach=1）/ shell（兜底，可能冷启动）
export function launchToast(r) {
  if (!r || r.ok === false) return { msg: `唤起失败：${r?.error || '未知错误'}`, type: 'error' };
  if (r.browser) return { msg: '正在唤起 VRChat…', type: 'success' };
  if (r.via === 'pipe') return { msg: '已发送到运行中的 VRChat', type: 'success' };
  if (r.via === 'launcher') return { msg: '已通过启动器转发给 VRChat', type: 'success' };
  if (r.degraded) {
    return {
      msg: 'VRChat 未在运行，已用系统协议唤起（可能会新开窗口）',
      type: 'warn',
      detail: r.detail
    };
  }
  return { msg: '已唤起 VRChat', type: 'success' };
}
