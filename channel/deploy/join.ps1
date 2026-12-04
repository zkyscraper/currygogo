param(
  [Parameter(Mandatory = $true)][string]$Code,
  [string]$BaseUrl = 'https://pm.currygogo.top',
  [string]$InstallDir = 'C:\CreeperFactory\dsh-bridge',
  [string]$NodeId = '',
  [string]$Name = $env:COMPUTERNAME,
  [string]$DigitalName = '小模',
  [string]$DshPath = '',
  [string]$DshHome = '',
  [switch]$NoStart
)

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

Write-Host ''
Write-Host '苦力狗工厂 · DSH 桥自助接入' -ForegroundColor Cyan
Write-Host '----------------------------------------'

$BaseUrl = $BaseUrl.TrimEnd('/')
try {
  $info = Invoke-RestMethod -Uri "$BaseUrl/api/enroll/$Code" -Method Get
} catch {
  $msg = $_.Exception.Message
  try {
    if ($_.Exception.Response) {
      $reader = New-Object System.IO.StreamReader($_.Exception.Response.GetResponseStream())
      $msg = $reader.ReadToEnd()
    }
  } catch {}
  throw "接入码无效或已使用：$msg"
}
if (-not $info.joinKey -or -not $info.server) {
  throw '接入信息不完整，请让管理员重新生成接入码。'
}

if (-not $NodeId) {
  $hostPart = ($env:COMPUTERNAME -replace '[^a-zA-Z0-9_-]', '-').ToLower()
  $NodeId = "node-$hostPart-" + (Get-Random -Minimum 1000 -Maximum 9999)
}
if (-not $Name) { $Name = $env:COMPUTERNAME }
if (-not $DshHome) { $DshHome = Join-Path $env:USERPROFILE '.dsh' }
if (-not (Test-Path $DshHome)) {
  throw "DSH_HOME 不存在：$DshHome。请先安装并运行一次 DeepSeek Harness。"
}

if (-not $DshPath) {
  $candidates = @(
    'E:\DSH\resources\runtime\cli\bin\dsh.cmd',
    'D:\DSH\resources\runtime\cli\bin\dsh.cmd',
    'C:\Program Files\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd',
    (Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd')
  )
  $DshPath = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
}
if (-not $DshPath -or -not (Test-Path $DshPath)) {
  throw '找不到 dsh.cmd。请用 -DshPath "E:\DSH\resources\runtime\cli\bin\dsh.cmd" 指定。'
}

Write-Host "平台：$($info.server)"
Write-Host "节点：$NodeId / $Name"
Write-Host "DSH：$DshPath"

New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
$zip = Join-Path $env:TEMP 'cf-dsh-bridge-portable.zip'
Write-Host '下载桥接包...'
Invoke-WebRequest -Uri $info.packageUrl -OutFile $zip -UseBasicParsing
if ($info.packageSha256) {
  $actual = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLower()
  if ($actual -ne $info.packageSha256.ToLower()) {
    throw '安装包校验失败，请重试或联系管理员。'
  }
}
Write-Host "解压到 $InstallDir"
Expand-Archive -Path $zip -DestinationPath $InstallDir -Force
Remove-Item $zip -Force -ErrorAction SilentlyContinue
if (-not (Test-Path (Join-Path $InstallDir 'start-bridge.bat'))) {
  throw '安装包不完整，缺少 start-bridge.bat。'
}

$config = [ordered]@{
  server = $info.server
  joinKey = $info.joinKey
  nodeId = $NodeId
  name = $Name
  digitalName = $DigitalName
  caps = @('dsh', 'blender', 'render')
  dsh = $DshPath
  dshHome = $DshHome
  workspaces = (Join-Path $InstallDir 'workspaces')
  useGateway = $true
  llmBaseUrl = "$($info.server)/llm/anthropic"
  llmSearchBaseUrl = "$($info.server)/llm"
  permissionMode = 'workspace-write'
  approvalPolicy = 'never'
  timeoutMinutes = 30
}
$json = $config | ConvertTo-Json -Depth 6
$configPath = Join-Path $InstallDir 'dsh\bridge.config.json'
New-Item -ItemType Directory -Force -Path (Split-Path $configPath) | Out-Null
$utf8 = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($configPath, $json, $utf8)
Write-Host "配置已写入 $configPath"

if ($NoStart) {
  Write-Host '已跳过启动（-NoStart）。'
  exit 0
}

Write-Host '启动桥接程序... 看到「注册成功」即接入完成。'
Start-Process -FilePath (Join-Path $InstallDir 'start-bridge.bat') -WorkingDirectory $InstallDir
