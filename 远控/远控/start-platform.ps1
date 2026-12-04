param([int]$Port = 8687)

$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  throw 'Node.js 18+ is required: https://nodejs.org/'
}
if (-not (Test-Path 'node_modules\ws')) {
  npm install --no-audit --no-fund
}

$env:PLATFORM_PORT = "$Port"
Write-Host ''
Write-Host '苦力狗工厂 · 工作站任务调度平台' -ForegroundColor Green
Write-Host "打开 http://127.0.0.1:$Port"
Write-Host '默认账号 admin / admin123'
Write-Host '另开窗口运行 platform\start-sim.bat 接入模拟工作站。'
Write-Host ''
node platform/server.js
