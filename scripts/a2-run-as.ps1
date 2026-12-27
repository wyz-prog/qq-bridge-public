# a2-run-as.ps1 — 以 A2 专用账户（DSH-Away）执行一个白名单动作。
#
# 设计要点：
#   · 本脚本由**当前用户**运行（读取 spec / 写结果），真正干活的子进程用 .NET
#     ProcessStartInfo(UserName/Password) 切换到 DSH-Away，走的是 CreateProcessWithLogonW。
#   · 子脚本通过 stdin 传入，不在磁盘落可执行文件；spec/结果都在仓库 state/ 下
#     （DSH-Away 对仓库有 deny ACL，读不到）。
#   · 凭据在仓库外（默认 %USERPROFILE%\.qq-bridge-secrets\a2-credential.json）。
#   · 动作只接受调用方传入的白名单动作；不支持的一律失败。
param(
  [Parameter(Mandatory = $true)][string]$SpecPath,
  [Parameter(Mandatory = $true)][string]$OutPath,
  [string]$CredentialPath
)

$ErrorActionPreference = 'Stop'

function Write-Result($obj) {
  $json = $obj | ConvertTo-Json -Depth 8 -Compress
  [IO.File]::WriteAllText($OutPath, $json, (New-Object Text.UTF8Encoding($false)))
}

try {
  $spec = Get-Content -LiteralPath $SpecPath -Raw | ConvertFrom-Json
  $credPath = if ($CredentialPath) { $CredentialPath } else { [string]$spec.credentialFile }
  if (-not $credPath) { throw '缺少 credentialFile' }
  $cred = Get-Content -LiteralPath $credPath -Raw | ConvertFrom-Json
  $account = [string]$cred.account
  $password = [string]$cred.password
  if (-not $account -or -not $password) { throw '凭据文件缺少 account / password' }

  $targetB64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$spec.target))
  $workdir = [string]$spec.workdir
  $prelude = '$ProgressPreference = ''SilentlyContinue''; [Console]::OutputEncoding = [Text.Encoding]::UTF8; $ErrorActionPreference = ''Stop'';'

  switch ([string]$spec.action) {
    'write_playground' {
      $contentB64 = [string]$spec.contentB64
      if ($contentB64.Length -gt 20000) {
        # 2026-12-14：环境变量块上限约 32KB，contentB64 内联进 A2_SCRIPT 会撑爆，
        # CreateProcessWithLogonW 直接报 "The parameter is incorrect"（121KB 的图
        # base64 后 161KB，必挂；11 字节假图能过，所以之前自测是绿的）。
        # 改成父进程落 Public 临时文件、子进程自己读，读完即删。
        $tmpFile = Join-Path $env:PUBLIC ('a2-payload-' + [guid]::NewGuid().ToString('N') + '.b64')
        [IO.File]::WriteAllText($tmpFile, $contentB64, [Text.Encoding]::ASCII)
        try { & icacls $tmpFile /grant "${account}:(R)" 2>&1 | Out-Null } catch { }
        $child = $prelude + @"
`$t=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('$targetB64'));
`$b=[Convert]::FromBase64String([IO.File]::ReadAllText('$tmpFile'));
`$d=[IO.Path]::GetDirectoryName(`$t); if(`$d){[IO.Directory]::CreateDirectory(`$d)|Out-Null};
[IO.File]::WriteAllBytes(`$t,`$b);
Remove-Item -LiteralPath '$tmpFile' -Force -ErrorAction SilentlyContinue;
@{ ok=`$true; target=`$t; bytes=`$b.Length } | ConvertTo-Json -Compress
"@
      } else {
        $child = $prelude + @"
`$t=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('$targetB64'));
`$b=[Convert]::FromBase64String('$contentB64');
`$d=[IO.Path]::GetDirectoryName(`$t); if(`$d){[IO.Directory]::CreateDirectory(`$d)|Out-Null};
[IO.File]::WriteAllBytes(`$t,`$b);
@{ ok=`$true; target=`$t; bytes=`$b.Length } | ConvertTo-Json -Compress
"@
      }
    }
    'remove_playground' {
      # 2026-12-14：清游乐场里的产物/自测残留（主进程只有 RX，只能让 DSH-Away 删）。
      # 只允许删 workdir（游乐场根）下的文件，越界直接拒。
      $pgRoot = [string]$spec.workdir
      [string[]]$rmRows = @(
        "`$t=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('$targetB64'));",
        "`$root='$pgRoot';",
        "`$full=[IO.Path]::GetFullPath(`$t); `$r=[IO.Path]::GetFullPath(`$root).TrimEnd('\')+'\';",
        "if(-not `$full.StartsWith(`$r,[StringComparison]::OrdinalIgnoreCase)){ throw '只能删游乐场里的文件' };",
        "if(-not (Test-Path -LiteralPath `$full)){ @{ ok=`$true; removed=`$false; reason='not-found' } | ConvertTo-Json -Compress } else { [IO.File]::Delete(`$full); `$still=(Test-Path -LiteralPath `$full); @{ ok=(`-not `$still); target=`$full; removed=(`-not `$still); stillExists=`$still } | ConvertTo-Json -Compress }"
      )
      $child = $prelude + ($rmRows -join [Environment]::NewLine)
    }

    'read_file' {
      $child = $prelude + @"
`$t=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('$targetB64'));
`$b=[IO.File]::ReadAllBytes(`$t);
@{ ok=`$true; target=`$t; bytes=`$b.Length; bodyB64=[Convert]::ToBase64String(`$b) } | ConvertTo-Json -Compress
"@
    }
    'list_windows' {
      $child = $prelude + @"
`$rows = @(Get-Process | Where-Object { `$_.MainWindowTitle -ne '' } | Select-Object @{n='title';e={`$_.MainWindowTitle}}, @{n='proc';e={`$_.ProcessName}}, @{n='pid';e={`$_.Id}} | Sort-Object proc);
`$t=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('$targetB64'));
`$lines=@('# 电脑上现在开着什么','',('- 可见窗口：{0} 个' -f `$rows.Count),'');
foreach(`$r in `$rows){ `$lines += ('- ' + `$r.title + '  [' + `$r.proc + ' #' + `$r.pid + ']') }
if(`$rows.Count -eq 0){ `$lines += '（现在没有可见窗口）' }
`$d=[IO.Path]::GetDirectoryName(`$t); if(`$d){[IO.Directory]::CreateDirectory(`$d)|Out-Null};
[IO.File]::WriteAllText(`$t, ((`$lines -join [Environment]::NewLine) + [Environment]::NewLine));
@{ ok=`$true; target=`$t; windows=`$rows.Count } | ConvertTo-Json -Compress
"@
    }
    'screenshot' {
      $child = $prelude + @"
Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing;
`$v=[System.Windows.Forms.SystemInformation]::VirtualScreen;
`$bmp=New-Object System.Drawing.Bitmap `$v.Width,`$v.Height;
`$g=[System.Drawing.Graphics]::FromImage(`$bmp);
`$g.CopyFromScreen(`$v.Left,`$v.Top,0,0,`$bmp.Size);
`$t=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('$targetB64'));
`$d=[IO.Path]::GetDirectoryName(`$t); if(`$d){[IO.Directory]::CreateDirectory(`$d)|Out-Null};
`$bmp.Save(`$t,[System.Drawing.Imaging.ImageFormat]::Png); `$g.Dispose(); `$bmp.Dispose();
`$st=Get-Item `$t;
@{ ok=`$true; target=`$t; bytes=`$st.Length; screen=('{0}x{1}' -f `$v.Width,`$v.Height) } | ConvertTo-Json -Compress
"@
    }
    'open_app' {
      $appB64 = [string]$spec.appB64
      $child = $prelude + @"
`$a=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('$appB64'));
Start-Process -FilePath `$a -ErrorAction Stop;
`$t=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('$targetB64'));
`$d=[IO.Path]::GetDirectoryName(`$t); if(`$d){[IO.Directory]::CreateDirectory(`$d)|Out-Null};
[IO.File]::WriteAllText(`$t, '# open_app' + [Environment]::NewLine);
@{ ok=`$true; target=`$t; app=`$a } | ConvertTo-Json -Compress
"@
    }
    'ping' { $child = $prelude + '@{ ok=$true; whoami=(whoami) } | ConvertTo-Json -Compress' }
    default { throw ('不支持的动作：' + [string]$spec.action) }
  }

  # 统一错误兜底：即使 prelude 出错，也返回结构化失败而不是"假成功"。
  $child = 'try {' + [Environment]::NewLine + $child + [Environment]::NewLine +
    '} catch { @{ ok=$false; error=$_.Exception.GetBaseException().Message } | ConvertTo-Json -Compress; exit 1 }'
  $child = $child.TrimStart([char]0xFEFF)
  # CreateProcessWithLogonW 的命令行上限约 1024 字符，不能把长脚本塞进 Arguments；
  # 脚本走环境变量（短命令行 + 长变量），子进程用 Invoke-Expression 执行。
  $scriptB64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($child))

  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $psi.Arguments = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$s=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:A2_SCRIPT)); Invoke-Expression $s"'
  $psi.UserName = $account
  $psi.Password = (ConvertTo-SecureString $password -AsPlainText -Force)
  $psi.UseShellExecute = $false
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.EnvironmentVariables['A2_SCRIPT'] = $scriptB64
  $psi.CreateNoWindow = $true
  if ($workdir) { $psi.WorkingDirectory = $workdir }

  $proc = [System.Diagnostics.Process]::Start($psi)
  $stdout = $proc.StandardOutput.ReadToEnd()
  $stderr = $proc.StandardError.ReadToEnd()
  $proc.WaitForExit()

  $ok = ($proc.ExitCode -eq 0)
  $inner = $stdout.Trim()
  Write-Result ([ordered]@{
    ok = $ok
    exitCode = $proc.ExitCode
    error = if ($ok) { '' } else { ($stderr + ' ' + $inner).Trim() }
    stdout = $inner
    stderr = $stderr.Trim()
    account = $account
  })
} catch {
  try { Write-Result ([ordered]@{ ok = $false; error = $_.Exception.GetBaseException().Message }) } catch { }
  exit 1
}
