param(
  [string]$Title = '小吉',
  [string]$Text = ''
)
$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -AssemblyName System.Drawing
  $shown = $Text
  if ($shown.Length -gt 240) { $shown = $shown.Substring(0, 240) + '…' }
  $n = New-Object System.Windows.Forms.NotifyIcon
  $n.Icon = [System.Drawing.SystemIcons]::Information
  $n.BalloonTipTitle = $Title
  $n.BalloonTipText = $shown
  $n.Visible = $true
  $n.ShowBalloonTip(8000)
  Start-Sleep -Seconds 4
  $n.Dispose()
} catch {}
