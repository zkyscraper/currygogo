# 苦力狗工厂：桥接进程看门狗
# 由计划任务每 3 分钟调用一次；发现桥接没在跑就把它拉起来。
$ErrorActionPreference = 'SilentlyContinue'
$dir = 'C:\CreeperFactory\dsh-bridge-desktop'
$bridge = Join-Path $dir 'dsh-bridge.js'
if (-not (Test-Path $bridge)) { exit 0 }

$running = Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -and $_.CommandLine -match 'dsh-bridge\.js' }
if ($running) { exit 0 }

$node = 'C:\Program Files\nodejs\node.exe'
if (-not (Test-Path $node)) {
  $found = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
  if (-not $found) { exit 0 }
  $node = $found
}
$config = Join-Path $dir 'dsh\bridge.config.json'
$arguments = @($bridge)
if (Test-Path $config) { $arguments += @('--config', $config) }
Start-Process -FilePath $node -ArgumentList $arguments -WorkingDirectory $dir -WindowStyle Hidden
Start-Sleep -Seconds 2
Add-Content -Path (Join-Path $dir 'watchdog.log') -Value ("[{0}] 桥接不在运行，已重新拉起" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'))