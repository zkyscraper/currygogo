# 苦力狗工厂：安装桥接看门狗（每 3 分钟检查一次）
# 用法：右键“使用 PowerShell 运行”
$ErrorActionPreference = 'Stop'
$dir = 'C:\CreeperFactory\dsh-bridge-desktop'
if (-not (Test-Path (Join-Path $dir 'dsh-bridge.js'))) {
  Write-Host "找不到 $dir\dsh-bridge.js，请先把这个脚本放到桥接目录再运行。" -ForegroundColor Red
  Read-Host "按回车退出"
  exit 1
}
$watchdog = Join-Path $dir 'keep-bridge-alive.ps1'
$source = Join-Path $PSScriptRoot 'keep-bridge-alive.ps1'
if (Test-Path $source) { Copy-Item $source $watchdog -Force }

$action = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$watchdog`""
schtasks /Delete /TN "CreeperBridgeWatchdog" /F 2>$null | Out-Null
schtasks /Create /TN "CreeperBridgeWatchdog" /TR $action /SC MINUTE /MO 3 /RL HIGHEST /F | Out-Null
schtasks /Run /TN "CreeperBridgeWatchdog" | Out-Null
Write-Host "已安装：每 3 分钟检查一次桥接，掉线会自动拉起。" -ForegroundColor Green
Write-Host "任务名：CreeperBridgeWatchdog"
Read-Host "按回车退出"