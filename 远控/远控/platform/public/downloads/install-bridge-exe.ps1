# 苦力狗工厂：桥接 EXE 版安装（无需 Node；可在无提权会话运行）
# 用法：powershell -ExecutionPolicy Bypass -File install-bridge-exe.ps1
$ErrorActionPreference = 'Stop'
$dir = 'C:\CreeperFactory\dsh-bridge-desktop'
$exe = Join-Path $dir 'creeper-bridge.exe'
$config = Join-Path $dir 'dsh\bridge.config.json'

if (-not (Test-Path $exe)) {
  Write-Host "下载 creeper-bridge.exe ..." -ForegroundColor Cyan
  $zip = Join-Path $env:TEMP 'creeper-bridge.zip'
  Invoke-WebRequest 'https://pm.currygogo.top/downloads/creeper-bridge-latest.zip' -OutFile $zip
  Expand-Archive -Path $zip -DestinationPath $env:TEMP -Force
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  Copy-Item (Join-Path $env:TEMP 'creeper-bridge.exe') $exe -Force
}
if (-not (Test-Path $config)) { throw "缺少配置文件：$config（从旧桥接目录拷过来）" }

# 1) 登录自启（隐藏窗口，无需提权）
$vbs = Join-Path $dir 'start-bridge-hidden.vbs'
$body = @"
Set shell = CreateObject("WScript.Shell")
shell.CurrentDirectory = "$dir"
shell.Run """$exe"" --config ""$config""", 0, False
"@
Set-Content -Path $vbs -Value $body -Encoding UTF8
Set-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'CreeperBridge' -Value "wscript.exe `"$vbs`""
Write-Host "已设置登录自启动" -ForegroundColor Green

# 2) 看门狗：优先复用已有的 CreeperBridgeWatchdog（改它指向的脚本），没有才尝试注册
$wd = Join-Path $dir 'keep-bridge-alive.ps1'
if (Test-Path $wd) { Copy-Item $wd "$wd.before-exe" -Force }
$wdBody = @"
`$ErrorActionPreference = 'SilentlyContinue'
`$exe = '$exe'
`$config = '$config'
`$running = Get-Process creeper-bridge -ErrorAction SilentlyContinue
if (`$running) { exit 0 }
Start-Process -FilePath `$exe -ArgumentList '--config', `$config -WorkingDirectory '$dir' -WindowStyle Hidden
Add-Content -Path '$dir\watchdog.log' -Value ("[{0}] EXE 不在运行，已拉起" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'))
"@
Set-Content -Path $wd -Value $wdBody -Encoding UTF8
$existing = Get-ScheduledTask -TaskName 'CreeperBridgeWatchdog' -ErrorAction SilentlyContinue
if ($existing) {
  Write-Host "复用已存在的 CreeperBridgeWatchdog（已指向 keep-bridge-alive.ps1）" -ForegroundColor Green
} else {
  try {
    $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$wd`""
    $trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 2)
    Register-ScheduledTask -TaskName 'CreeperBridgeWatchdog' -Action $action -Trigger $trigger -Description '苦力狗工厂桥接看门狗（EXE）' -Force -ErrorAction Stop | Out-Null
    Write-Host "已注册看门狗 CreeperBridgeWatchdog（每 2 分钟）" -ForegroundColor Green
  } catch {
    Write-Host "无提权，跳过注册计划任务；请手动跑一次 keep-bridge-alive.ps1 或重启电脑触发自启" -ForegroundColor Yellow
  }
}

# 3) 停掉旧进程并启动 EXE
Get-Process creeper-bridge -ErrorAction SilentlyContinue | Stop-Process -Force
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match 'dsh-bridge' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
Start-Sleep -Seconds 2
Start-Process -FilePath $exe -ArgumentList '--config', $config -WorkingDirectory $dir -WindowStyle Hidden
Write-Host "桥接已启动（EXE 版）" -ForegroundColor Green