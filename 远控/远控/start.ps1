param(
  [int]$Port = 8686,
  [switch]$BuildAgent
)

$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  throw 'Node.js 18+ is required: https://nodejs.org/'
}

if (-not (Test-Path 'node_modules\ws')) {
  Write-Host 'Installing dependencies...' -ForegroundColor Cyan
  npm install --no-audit --no-fund
}

if ($BuildAgent -or -not (Test-Path 'agent\dist\YaoyangAgent.exe')) {
  Write-Host 'Building the Windows host agent...' -ForegroundColor Cyan
  & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'agent\build.ps1')
}

$env:PORT = "$Port"
Write-Host ''
Write-Host 'Yaoyang Remote is starting...' -ForegroundColor Green
Write-Host "Open http://127.0.0.1:$Port in your browser."
Write-Host 'Press Ctrl+C to stop.'
Write-Host ''

node server/server.js
