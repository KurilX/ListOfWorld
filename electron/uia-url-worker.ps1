# Browser address-bar watcher (long-running, spawned by the Electron main process via a pipe)
# ---------------------------------------------------------------------------
# Why this exists: when the user picks "Open in browser" inside VRChat, the browser
# lands on https://vrchat.com/home/launch?worldId=wrld_xxx (or /home/world/wrld_xxx).
# We want to notice that page and offer to import the world.
#
# Design notes (learned the hard way):
#   1. Scan EVERY browser window, not just the foreground one. VRChat keeps itself
#      in front almost all the time, so a foreground-only watcher never fires.
#      Reading a background window's address bar through UI Automation is safe and
#      does NOT need focus, does NOT steal focus, and does NOT touch the game.
#   2. Cache the address-bar element per WINDOW HANDLE, not per process id.
#      One browser process owns every window, so a pid-keyed cache makes two
#      windows share one cached element and read the wrong address.
#   3. Code below is deliberately ASCII-only. PowerShell 5.1 decodes a BOM-less
#      script as ANSI, which mangles the Chinese/CJK address-bar names and makes
#      the match fail silently. Names are therefore built from char codes, and
#      this file is saved as UTF-8 *with* BOM as a second line of defence.
#   4. Minimised windows have no meaningful UI tree; they are skipped.
#
# Output (one line per newly seen address, never repeated):
#   READY
#   URL|<address>
#   ERR|<message>

$ErrorActionPreference = 'Continue'

try {
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
} catch {
  [Console]::Out.WriteLine('ERR|Add-Type failed: ' + $_.Exception.Message)
  exit 1
}

if (-not ('LowBrowserWin' -as [type])) {
  Add-Type @"
using System;
using System.Runtime.InteropServices;
public class LowBrowserWin {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
}
"@
}

$AE = [System.Windows.Automation.AutomationElement]
$TS = [System.Windows.Automation.TreeScope]
$CT = [System.Windows.Automation.ControlType]
$editCond = New-Object System.Windows.Automation.PropertyCondition($AE::ControlTypeProperty, $CT::Edit)
$browsers = @('chrome', 'msedge', 'brave', 'opera', 'vivaldi', 'firefox', 'thorium', 'librewolf', 'arc')

# Address-bar name fragments. CJK ones are built from code points so the file
# stays ASCII-only: 0x5730 0x5740 = "address" (zh), 0x641C 0x7D22 = "search" (zh).
$cnAddress = [string][char]0x5730 + [string][char]0x5740
$cnSearch = [string][char]0x641C + [string][char]0x7D22
$addrHints = @('Address', 'Omnibox', 'Search', 'URL', $cnAddress, $cnSearch)

$script:cache = @{}     # hwnd(string) -> ValuePattern
$script:lastSeen = @{}  # hwnd(string) -> last emitted address
$script:warm = $false   # first pass only records, never emits

function Is-UrlLike([string]$v) {
  if (-not $v) { return $false }
  if ($v.Length -lt 4) { return $false }
  if ($v -match '\s') { return $false }
  if ($v -match '^[a-zA-Z][a-zA-Z0-9+.-]*://') { return $true }
  # Address bar often shows the bare host path, e.g. "vrchat.com/home/world/wrld_x"
  if ($v -match '^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(/|$)') { return $true }
  return $false
}

function Score-Edit($e) {
  $score = 0
  try {
    $id = [string]$e.Current.AutomationId
    $nm = [string]$e.Current.Name
    foreach ($h in $addrHints) {
      if ($nm -and $nm.Contains($h)) { $score += 10; break }
    }
    if ($id -eq 'input') { $score += 8 }
    # Newer Chromium/Edge expose the omnibox as view_<n>
    if ($id -match '^view_\d+$') { $score += 3 }
  } catch { }
  return $score
}

function Find-AddrPattern($win) {
  $best = $null
  $bestScore = -1
  try {
    foreach ($e in $win.FindAll($TS::Descendants, $editCond)) {
      try {
        $vp = $e.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
        $val = [string]$vp.Current.Value
        if (-not (Is-UrlLike $val)) { continue }
        $s = Score-Edit $e
        if ($s -gt $bestScore) { $best = $vp; $bestScore = $s }
      } catch { }
    }
  } catch {
    return $null
  }
  return $best
}

function Get-WindowAddress([IntPtr]$hwnd) {
  $key = [string]$hwnd.ToInt64()
  $vp = $script:cache[$key]
  if ($vp) {
    try {
      $v = [string]$vp.Current.Value
      if (Is-UrlLike $v) { return $v }
      # Element went stale (tab changed / window rebuilt) -> re-scan once
      $script:cache.Remove($key)
    } catch {
      $script:cache.Remove($key)
    }
  }
  $win = $null
  try { $win = $AE::FromHandle($hwnd) } catch { return $null }
  if (-not $win) { return $null }
  $found = Find-AddrPattern $win
  if (-not $found) { return $null }
  $script:cache[$key] = $found
  try { return [string]$found.Current.Value } catch { $script:cache.Remove($key); return $null }
}

function Get-BrowserWindows {
  $out = @()
  try {
    $kids = $AE::RootElement.FindAll($TS::Children, [System.Windows.Automation.Condition]::TrueCondition)
  } catch {
    return $out
  }
  foreach ($w in $kids) {
    try {
      $wpid = $w.Current.ProcessId
      $p = Get-Process -Id $wpid -ErrorAction SilentlyContinue
      if (-not $p) { continue }
      if ($browsers -notcontains $p.ProcessName) { continue }
      if (-not $w.Current.Name) { continue }
      $h = [IntPtr]$w.Current.NativeWindowHandle
      if ($h -eq [IntPtr]::Zero) { continue }
      if ([LowBrowserWin]::IsIconic($h)) { continue }
      if (-not [LowBrowserWin]::IsWindowVisible($h)) { continue }
      $out += $h
    } catch { }
  }
  return $out
}

[Console]::Out.WriteLine('READY')
[Console]::Out.Flush()

# How often to sweep every browser window. Reading a cached element is cheap;
# the costly part is enumerating top-level windows, which is a few tens of ms.
$intervalMs = 1000
$idleSweeps = 0

while ($true) {
  try {
    $hwnds = Get-BrowserWindows
    foreach ($h in $hwnds) {
      $url = Get-WindowAddress $h
      if (-not $url) { continue }
      $key = [string]$h.ToInt64()
      $prev = $script:lastSeen[$key]
      if ($url -eq $prev) { continue }
      $script:lastSeen[$key] = $url
      # First sweep: swallow whatever is already open so the user is not asked
      # about pages they were looking at before the app started.
      if ($script:warm) {
        [Console]::Out.WriteLine('URL|' + $url)
        [Console]::Out.Flush()
      }
    }
    if (-not $script:warm) {
      $script:warm = $true
      [Console]::Out.WriteLine('WARM|done')
      [Console]::Out.Flush()
    }
    if ($hwnds.Count -eq 0) { $idleSweeps++ } else { $idleSweeps = 0 }
  } catch {
    try {
      [Console]::Out.WriteLine('ERR|loop: ' + $_.Exception.Message)
      [Console]::Out.Flush()
    } catch { }
  }
  Start-Sleep -Milliseconds $intervalMs
}
