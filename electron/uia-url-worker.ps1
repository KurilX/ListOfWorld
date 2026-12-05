# 浏览器地址栏读取 worker（常驻，由 Electron 主进程以 fd 管道拉起）
# ---------------------------------------------------------------------------
# 目的：用户在 VRChat 里点「在浏览器中打开世界」后，浏览器会跳到
#       https://vrchat.com/home/world/wrld_xxx ，我们要能捕获到这个地址。
#
# 做法：只在「前台窗口是浏览器」时，用 UI Automation 读它的地址栏控件
#       （Chrome/Edge 的地址栏 AutomationId = "input"，Name 含「地址/Address」）。
#       只在 URL 变化时输出一行，避免刷屏：
#           URL|<url>
#
# 性能：前台窗口单次读取约 30–50ms；本 worker 常驻，每 tick 只做一次
#       GetForegroundWindow + 读一个 ValuePattern，不遍历整棵控件树。
#       首次命中某个浏览器窗口时才做一次 Descendants 查找并缓存该元素。
#
# 退出：父进程关闭管道后 Read-Host 会拿到 EOF，循环退出。

$ErrorActionPreference = 'Continue'
try {
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
} catch {
  [Console]::Out.WriteLine('ERR|Add-Type failed: ' + $_.Exception.Message)
  exit 1
}

if (-not ('VrcFgWin' -as [type])) {
  Add-Type @"
using System;
using System.Runtime.InteropServices;
public class VrcFgWin {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
}
"@
}

$AE = [System.Windows.Automation.AutomationElement]
$TS = [System.Windows.Automation.TreeScope]
$CT = [System.Windows.Automation.ControlType]
$editCond = New-Object System.Windows.Automation.PropertyCondition($AE::ControlTypeProperty, $CT::Edit)
$browsers = @('chrome', 'msedge', 'brave', 'opera', 'vivaldi', 'firefox', 'thorium', 'librewolf', 'arc')

$script:lastEmit = ''
$script:cache = @{}   # 进程 id -> ValuePattern

function Get-AddrValue([IntPtr]$hwnd) {
  $win = $null
  try { $win = $AE::FromHandle($hwnd) } catch { return $null }
  if (-not $win) { return $null }

  $pid2 = 0
  [void][VrcFgWin]::GetWindowThreadProcessId($hwnd, [ref]$pid2)
  if ($pid2 -le 0) { return $null }

  $proc = Get-Process -Id $pid2 -ErrorAction SilentlyContinue
  if (-not $proc) { return $null }
  if ($browsers -notcontains $proc.ProcessName) { return $null }

  $key = [string]$pid2
  $vp = $script:cache[$key]
  if ($vp) {
    try { return [string]$vp.Current.Value } catch { $script:cache.Remove($key) }
  }

  # 首次：在该浏览器窗口里找地址栏（AutomationId=input 或 Name 含地址/Address）
  $best = $null
  $bestScore = 0
  try {
    foreach ($e in $win.FindAll($TS::Descendants, $editCond)) {
      try {
        $v = $e.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
        $score = 0
        if ($e.Current.AutomationId -eq 'input') { $score += 5 }
        if ($e.Current.Name -match '地址|Address|Search|搜索') { $score += 3 }
        if ($score -gt $bestScore) { $best = $v; $bestScore = $score }
      } catch { }
    }
  } catch {
    return $null
  }
  if (-not $best) { return $null }
  $script:cache[$key] = $best
  try { return [string]$best.Current.Value } catch { $script:cache.Remove($key); return $null }
}

[Console]::Out.WriteLine('READY')
[Console]::Out.Flush()

# 预热：先把「当前已经在浏览器里开着的地址」吃掉，不输出。
# 否则每次启动 App 都会对用户当下正在看的那个页面弹一次导入询问。
$script:warmup = 0
while ($script:warmup -lt 3) {
  try {
    $h0 = [VrcFgWin]::GetForegroundWindow()
    if ($h0 -ne [IntPtr]::Zero) {
      $u0 = Get-AddrValue $h0
      if ($u0) { $script:lastEmit = $u0; break }
    }
  } catch { }
  $script:warmup += 1
  Start-Sleep -Milliseconds 250
}

while ($true) {
  try {
    $h = [VrcFgWin]::GetForegroundWindow()
    if ($h -ne [IntPtr]::Zero) {
      $url = Get-AddrValue $h
      if ($url -and $url -ne $script:lastEmit) {
        $script:lastEmit = $url
        [Console]::Out.WriteLine('URL|' + $url)
        [Console]::Out.Flush()
      }
    }
  } catch { }
  Start-Sleep -Milliseconds 1200
}
