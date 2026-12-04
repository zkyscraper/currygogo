# 苦力狗工厂：把桥接做成“开机常驻”的后台程序（计划任务，无需第三方 EXE）
# 用法（管理员 PowerShell）：powershell -ExecutionPolicy Bypass -File install-bridge-service.ps1
$ErrorActionPreference = 'Stop'
$dir = 'C:\CreeperFactory\dsh-bridge-desktop'
$bridge = Join-Path $dir 'dsh-bridge.js'
$config = Join-Path $dir 'dsh\bridge.config.json'
$node = 'C:\Program Files\nodejs\node.exe'
if (-not (Test-Path $node)) { $node = (Get-Command node.exe).Source }
if (-not (Test-Path $bridge)) { throw "找不到 $bridge" }

$action = New-ScheduledTaskAction -Execute $node -Argument "`"$bridge`" --config `"$config`"" -WorkingDirectory $dir
$trigger = New-ScheduledTaskTrigger -AtStartup
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit (New-TimeSpan -Days 3650)
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType S4U -RunLevel Highest

Register-ScheduledTask -TaskName 'CreeperBridge' -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description '苦力狗工厂桥接常驻' -Force | Out-Null
Write-Host "已注册开机启动任务 CreeperBridge（崩溃后 1 分钟内自动重启，最多 999 次）" -ForegroundColor Green

# 再补一个每 2 分钟的看门狗，防止“任务显示在跑但进程已死”
$wd = Join-Path $dir 'keep-bridge-alive.ps1'
if (Test-Path $wd) {
  $action2 = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$wd`""
  $trigger2 = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 2)
  Register-ScheduledTask -TaskName 'CreeperBridgeWatchdog' -Action $action2 -Trigger $trigger2 -Description '桥接看门狗' -Force | Out-Null
  Write-Host "已注册看门狗 CreeperBridgeWatchdog（每 2 分钟检查一次）" -ForegroundColor Green
}