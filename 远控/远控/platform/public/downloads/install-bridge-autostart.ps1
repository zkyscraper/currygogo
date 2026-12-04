# 给 DSH 桥注册开机自启（登录时启动 + 失败自动重启）
# 用法：
#   powershell -ExecutionPolicy Bypass -File install-bridge-autostart.ps1
#   powershell -ExecutionPolicy Bypass -File install-bridge-autostart.ps1 -InstallDir "C:\CreeperFactory\dsh-bridge-desktop" -NodeExe "C:\Program Files\nodejs\node.exe"
param(
  [string]$InstallDir = 'C:\CreeperFactory\dsh-bridge-desktop',
  [string]$ConfigRelPath = 'dsh\bridge.config.json',
  [string]$NodeExe = 'C:\Program Files\nodejs\node.exe',
  [string]$TaskName = ''
)

$ErrorActionPreference = 'Stop'

$bridge = Join-Path $InstallDir 'dsh-bridge.js'
$config = Join-Path $InstallDir $ConfigRelPath
if (-not (Test-Path $bridge)) { throw "找不到 $bridge" }
if (-not (Test-Path $config)) { throw "找不到 $config" }
if (-not (Test-Path $NodeExe)) {
  $found = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
  if (-not $found) { throw "找不到 node.exe，请用 -NodeExe 指定路径" }
  $NodeExe = $found
}

# 用配置里的 nodeId 给任务命名，避免多节点机器互相覆盖
if (-not $TaskName) {
  $id = 'bridge'
  try {
    $json = Get-Content $config -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($json.nodeId) { $id = $json.nodeId }
  } catch {}
  $TaskName = "CreeperDshBridge-$id"
}

# 日志文件
$outLog = Join-Path $InstallDir 'bridge.out.log'
$errLog = Join-Path $InstallDir 'bridge.err.log'

$action = New-ScheduledTaskAction -Execute $NodeExe `
  -Argument "`"$bridge`" --config `"$config`"" `
  -WorkingDirectory $InstallDir

$trigger = New-ScheduledTaskTrigger -AtLogOn

$settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -StartWhenAvailable `
  -RestartCount 999 `
  -RestartInterval (New-TimeSpan -Minutes 1) `
  -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -MultipleInstances IgnoreNew

$registered = $false
try {
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
  $registered = $true
  Write-Host "已注册计划任务：$TaskName" -ForegroundColor Green
} catch {
  Write-Host "计划任务注册失败（通常是没有管理员权限）：$($_.Exception.Message)" -ForegroundColor Yellow
  Write-Host "改用启动文件夹方式（不需要管理员权限）" -ForegroundColor Yellow
  $startup = [Environment]::GetFolderPath('Startup')
  $vbs = Join-Path $startup "$TaskName.vbs"
  $cmdLine = '"' + $NodeExe + '" "' + $bridge + '" --config "' + $config + '"'
  $escapedCmd = $cmdLine.Replace('"', '""')
  $vbsBody = @"
Set shell = CreateObject("WScript.Shell")
shell.CurrentDirectory = "$InstallDir"
shell.Run "$escapedCmd", 0, False
"@
  [System.IO.File]::WriteAllText($vbs, $vbsBody, (New-Object System.Text.UTF8Encoding($false)))
  Write-Host "已写入启动项：$vbs" -ForegroundColor Green
}
Write-Host "  程序：$NodeExe"
Write-Host "  脚本：$bridge"
Write-Host "  配置：$config"
Write-Host "（下次登录 Windows 时自动启动；当前进程不受影响）"

$running = Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine -match 'dsh-bridge\.js' }
if (-not $running) {
  Write-Host "当前没有在跑的桥进程，现在启动一个…" -ForegroundColor Yellow
  Start-Process -FilePath $NodeExe -ArgumentList @("`"$bridge`"", '--config', "`"$config`"") `
    -WorkingDirectory $InstallDir -WindowStyle Hidden `
    -RedirectStandardOutput $outLog -RedirectStandardError $errLog
  Start-Sleep -Seconds 2
}
if ($registered) {
  Get-ScheduledTask -TaskName $TaskName | Select-Object TaskName, State | Format-Table -AutoSize
} else {
  Get-ChildItem ([Environment]::GetFolderPath('Startup')) -Filter 'CreeperDshBridge-*.vbs' | Select-Object Name, LastWriteTime | Format-Table -AutoSize
}
