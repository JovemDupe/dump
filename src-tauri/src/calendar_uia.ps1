param(
  [Parameter(Mandatory = $true)][string]$TitleB64,
  [int]$StartTimeoutSec = 25,
  [int]$SaveTimeoutSec = 15
)
$ErrorActionPreference = "Stop"
try {
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
} catch {
  Write-Output "ERR_UIA"
  exit 2
}

function Norm-Text([string]$s) {
  if ($null -eq $s) { return "" }
  try {
    $d = $s.Normalize([System.Text.NormalizationForm]::FormD)
    $sb = New-Object System.Text.StringBuilder
    foreach ($ch in $d.ToCharArray()) {
      $cat = [System.Globalization.CharUnicodeInfo]::GetUnicodeCategory($ch)
      if ($cat -ne [System.Globalization.UnicodeCategory]::NonSpacingMark) { [void]$sb.Append($ch) }
    }
    return $sb.ToString().ToLowerInvariant().Trim()
  } catch {
    return $s.ToLowerInvariant().Trim()
  }
}

function Get-Value($el) {
  try {
    $v = $el.GetCurrentPropertyValue([System.Windows.Automation.ValuePattern]::ValueProperty)
    if ($null -eq $v) { return "" }
    return [string]$v
  } catch { return "" }
}

function Is-BrowserProc([int]$pid2) {
  $p = Get-Process -Id $pid2 -ErrorAction SilentlyContinue
  if (-not $p) { return $false }
  $n = $p.ProcessName.ToLowerInvariant()
  return ($n -eq "chrome" -or $n -eq "msedge")
}

function Title-Matches([string]$actual, [string]$expectedNorm) {
  $vn = Norm-Text $actual
  if (-not $vn) { return $false }
  if ($vn -eq $expectedNorm) { return $true }
  $base = $expectedNorm.TrimEnd([char]0x2026).Trim()
  if ($base.Length -ge 8 -and $vn.StartsWith($base)) { return $true }
  if ($vn.Length -ge 8 -and $expectedNorm.StartsWith($vn)) { return $true }
  return $false
}

$title = ""
try {
  $title = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($TitleB64))
} catch {
  Write-Output "ERR_TITLE"
  exit 2
}
$expNorm = Norm-Text $title
if (-not $expNorm) { $expNorm = "evento" }

$root = [System.Windows.Automation.AutomationElement]::RootElement
$trueCond = [System.Windows.Automation.Condition]::TrueCondition

function Find-EventPage {
  $wins = $root.FindAll([System.Windows.Automation.TreeScope]::Children, $trueCond)
  foreach ($w in $wins) {
    try {
      if ($w.Current.ClassName -ne "Chrome_WidgetWin_1") { continue }
      if (-not (Is-BrowserProc ([int]$w.Current.ProcessId))) { continue }
      $all = $w.FindAll([System.Windows.Automation.TreeScope]::Descendants, $trueCond)
      if ($all.Count -lt 30) { continue }
      $doc = $null
      foreach ($e in $all) {
        try {
          if ($e.Current.ControlType.ProgrammaticName -eq "ControlType.Document") {
            $u = Get-Value $e
            if ($u -match "calendar\.google\.com" -and $u -match "eventedit") { $doc = $e; break }
          }
        } catch {}
      }
      if (-not $doc) { continue }
      $titleOk = $false
      $saveBtn = $null
      $docAll = $doc.FindAll([System.Windows.Automation.TreeScope]::Descendants, $trueCond)
      foreach ($e in $docAll) {
        try {
          $ct = $e.Current.ControlType.ProgrammaticName
          if ($ct -eq "ControlType.Edit") {
            $val = Get-Value $e
            if (Title-Matches $val $expNorm) { $titleOk = $true }
          } elseif ($ct -eq "ControlType.Button" -and $e.Current.Name -match "^(Salvar|Save)$") {
            $saveBtn = $e
          }
        } catch {}
      }
      if ($saveBtn -and $saveBtn.Current.IsEnabled -and $titleOk) {
        return @{ win = $w; hwnd = [int]$w.Current.NativeWindowHandle; btn = $saveBtn; state = "ready" }
      }
      if ($doc) {
        $hint = if ($saveBtn -and -not $titleOk) { "title" } elseif (-not $saveBtn) { "button" } else { "wait" }
        return @{ win = $w; hwnd = [int]$w.Current.NativeWindowHandle; btn = $saveBtn; state = $hint }
      }
    } catch {}
  }
  return $null
}

$deadline = (Get-Date).AddSeconds($StartTimeoutSec)
$seenDoc = $false
$seenTitle = $false
$seenButton = $false
$clicked = $false
$hwnd = 0
while ((Get-Date) -lt $deadline) {
  $found = Find-EventPage
  if ($found) {
    $seenDoc = $true
    if ($found.btn) { $seenButton = $true }
    if ($found.state -eq "title") { $seenTitle = $false } elseif ($found.state -eq "button") { $seenButton = $false }
    if ($found.state -eq "ready") {
      $seenTitle = $true
      try {
        $inv = $found.btn.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
        $inv.Invoke()
        $clicked = $true
        $hwnd = $found.hwnd
        Write-Output "CLICKED"
        break
      } catch {
        Write-Output "ERR_INVOKE"
        exit 4
      }
    } elseif ($found.btn) {
      # Button exists: infer the title probably matched even if our state says title missing
    }
  }
  Start-Sleep -Milliseconds 300
}

if (-not $clicked) {
  if (-not $seenDoc) { Write-Output "TIMEOUT_NO_PAGE" }
  elseif (-not $seenButton) { Write-Output "TIMEOUT_NO_BUTTON" }
  else { Write-Output "TIMEOUT_NO_TITLE" }
  exit 3
}

# Wait for Google Calendar to leave the eventedit page (redirect back to the calendar = saved).
$saveDeadline = (Get-Date).AddSeconds($SaveTimeoutSec)
while ((Get-Date) -lt $saveDeadline) {
  Start-Sleep -Milliseconds 350
  try {
    $win = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$hwnd)
    if (-not $win) { Write-Output "SAVED"; exit 0 }
    $all = $win.FindAll([System.Windows.Automation.TreeScope]::Descendants, $trueCond)
    $stillEdit = $false
    foreach ($e in $all) {
      try {
        if ($e.Current.ControlType.ProgrammaticName -eq "ControlType.Document") {
          $u = Get-Value $e
          if ($u -match "calendar\.google\.com" -and $u -match "eventedit") { $stillEdit = $true; break }
        }
      } catch {}
    }
    if (-not $stillEdit) { Write-Output "SAVED"; exit 0 }
  } catch {
    Write-Output "SAVED"
    exit 0
  }
}
Write-Output "TIMEOUT_NOT_SAVED"
exit 5
