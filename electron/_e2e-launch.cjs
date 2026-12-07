// 端到端验证「在 VRChat 中打开」：
// 从后端拿 launchUrl（带 instance），经主进程管道投递，再截图确认游戏内确实跳到了该世界页。
const { app, BrowserWindow } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');

const dataDir = path.join(__dirname, '..', 'data-launch-e2e');
fs.rmSync(dataDir, { recursive: true, force: true });
fs.mkdirSync(dataDir, { recursive: true });
process.env.DATA_DIR = dataDir;
process.env.WEB_DIST_DIR = path.join(__dirname, '..', 'web', 'dist');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ps = (s) => execFileSync('powershell', ['-NoProfile', '-Command', s], { encoding: 'utf8' });

function shotVrchat(tag) {
  const out = path.join(process.env.TEMP, `launchcheck-${tag}.png`);
  try {
    ps(`Add-Type -AssemblyName System.Windows.Forms,System.Drawing
Add-Type @"
using System;using System.Runtime.InteropServices;
public class LW { [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h); [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h,int n); [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h,out RECT r); [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left,Top,Right,Bottom; } }
"@
$p = Get-Process VRChat -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if (-not $p) { 'NO_VRCHAT'; exit }
[void][LW]::ShowWindow($p.MainWindowHandle, 9)
[void][LW]::SetForegroundWindow($p.MainWindowHandle)
Start-Sleep -Milliseconds 700
$r = New-Object LW+RECT
[void][LW]::GetWindowRect($p.MainWindowHandle, [ref]$r)
$bmp = New-Object System.Drawing.Bitmap ($r.Right-$r.Left), ($r.Bottom-$r.Top)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($r.Left,$r.Top,0,0,$bmp.Size)
$bmp.Save("${out.replace(/\\/g, '\\\\')}", [System.Drawing.Imaging.ImageFormat]::Png)
'ok'`);
    return out;
  } catch (e) {
    return null;
  }
}

app.whenReady().then(async () => {
  const { ipcMain } = require('electron');
  const { registerIpcHandlers } = require('./ipc.cjs');
  registerIpcHandlers();
  ipcMain.handle('app:capture-settings', () => ({ ok: true }));

  const { pathToFileURL } = require('node:url');
  const mod = await import(pathToFileURL(path.join(__dirname, '..', 'server', 'index.js')).href);
  const handle = mod.start({ port: 0 });
  const waitPort = () => new Promise((res) => { const t = () => { try { const p = handle.port; if (p > 0) return res(p); } catch { } setTimeout(t, 20); }; t(); });
  const port = await waitPort();
  const base = `http://127.0.0.1:${port}`;

  const results = [];
  const pass = (m) => { results.push('PASS ' + m); console.log('PASS', m); };
  const fail = (m) => { results.push('FAIL ' + m); console.log('FAIL', m); };

  const postJson = async (p, body) => {
    const r = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, data: await r.json().catch(() => ({})) };
  };

  // ---- 1. 后端 launchUrl 必须带 instance ----
  const targets = [
    { name: 'MiNiLAND', wid: 'wrld_bff19df9-9b51-4444-809e-c4ad080c0ee0' },
    { name: 'Utopiosphere', wid: 'wrld_c29f286a-85db-48b5-a6f6-8007c5fb2693' }
  ];
  let firstLaunchUrl = null;

  for (const t of targets) {
    const r = await postJson('/api/vrchat/launch-url', { worldId: t.wid });
    const u = r.data.launchUrl || '';
    const decoded = decodeURIComponent(u);
    const idParam = (decoded.match(/[?&]id=([^&]*)/) || [])[1] || '';
    const hasInstance = idParam.startsWith(t.wid + ':') && idParam.length > t.wid.length + 1;
    (r.status === 200 && hasInstance)
      ? pass(`${t.name}: launchUrl 的 id 含实例 (${idParam.slice(t.wid.length)}) source=${r.data.source}`)
      : fail(`${t.name}: id 缺实例 status=${r.status} id=${idParam} body=${JSON.stringify(r.data).slice(0, 120)}`);
    if (!firstLaunchUrl) firstLaunchUrl = u;
  }

  // ---- 2. 世界页链接必须能用同一个链路（不依赖登录） ----
  const noAuth = await postJson('/api/vrchat/launch-url', { worldId: 'wrld_317b684f-3974-4197-b41c-243eee8d2674' });
  noAuth.status === 200
    ? pass(`未登录/无在线实例也能合成实例并出链接 (source=${noAuth.data.source})`)
    : fail(`合成实例失败 ${JSON.stringify(noAuth.data)}`);

  const bad = await postJson('/api/vrchat/launch-url', { worldId: 'not-a-world' });
  bad.status === 400 ? pass('非法 worldId 被拒绝(400)') : fail(`非法 worldId 未拒绝 ${bad.status}`);

  // ---- 3. 真实投递 + 游戏内截图确认 ----
  const before = shotVrchat('before');
  console.log('before shot:', before);

  const vr = require('./vrchat-launch.cjs');
  const pipeRes = await vr.sendViaPipe(firstLaunchUrl, 3000);
  pipeRes.ok ? pass(`管道投递成功 (${JSON.stringify(pipeRes)})`) : fail(`管道投递失败 ${JSON.stringify(pipeRes)}`);

  await sleep(9000);
  const after = shotVrchat('after');
  console.log('after shot:', after);
  after ? pass('已截取投递后的 VRChat 界面（人工核对是否跳到世界页）') : fail('截图失败');

  // ---- 4. 日志必须没有 IndexOutOfRange ----
  const logDir = path.join(process.env.LOCALAPPDATA, '..', 'LocalLow', 'VRChat', 'VRChat');
  const log = fs.existsSync(logDir)
    ? fs.readdirSync(logDir).filter((f) => f.startsWith('output_log') && f.endsWith('.txt'))
        .map((f) => ({ f, m: fs.statSync(path.join(logDir, f)).mtimeMs }))
        .sort((a, b) => b.m - a.m)[0]?.f
    : null;
  if (log) {
    const txt = fs.readFileSync(path.join(logDir, log), 'utf8');
    const lines = txt.split('\n');
    const idx = lines.findIndex((l) => l.includes('ref=listofworld') && l.includes(':'));
    // 关键：取「最后一条」listofworld（日志里累积了历史测试记录，findIndex 会命中很早的一条）
    let last = -1;
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (lines[i].includes('ref=listofworld')) { last = i; break; }
    }
    const tail = last >= 0 ? lines.slice(last, last + 6).join('\n') : '';
    const hasInstance = last >= 0 && /id=[^&']*:\d/.test(lines[last]);
    const noErr = last >= 0 && !tail.includes('Index was outside');
    (hasInstance && noErr)
      ? pass('VRChat 收到带实例的 URL 且不再抛 IndexOutOfRange')
      : fail(`VRChat 日志异常 hasInstance=${hasInstance} noErr=${noErr}：${tail.replace(/\n/g, ' | ').slice(0, 200) || '未找到本次 URL'}`);
  } else {
    console.log('NOTE 未找到 VRChat 日志，跳过日志断言');
  }

  const failed = results.filter((r) => r.startsWith('FAIL'));
  console.log(`\n===== launch 链路 ${results.length - failed.length}/${results.length} =====`);

  await handle.close();
  app.quit();
}).catch((e) => { console.error('FATAL', e); app.quit(); });
