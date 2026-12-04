# Build the Yaoyang Remote Windows host agent (.NET Framework 4.x, no SDK needed)
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$src = Join-Path $PSScriptRoot 'src\Agent.cs'
$outDir = Join-Path $PSScriptRoot 'dist'
$outExe = Join-Path $outDir 'YaoyangAgent.exe'
$manifest = Join-Path $PSScriptRoot 'app.manifest'
$defaults = Join-Path $PSScriptRoot 'ServerDefaults.cs'

$cscCandidates = @(
  (Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'),
  (Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe')
)
$csc = $cscCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $csc) {
  throw 'Cannot find csc.exe (.NET Framework 4.x is required)'
}

$port = if ($env:YAOYANG_PORT) { $env:YAOYANG_PORT } else { '8686' }
$lanIp = $null
$defaultRoute = Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue |
  Sort-Object RouteMetric, InterfaceMetric |
  Select-Object -First 1
if ($defaultRoute) {
  $lanIp = Get-NetIPAddress -InterfaceIndex $defaultRoute.InterfaceIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue |
    Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } |
    Select-Object -First 1 -ExpandProperty IPAddress
}
if (-not $lanIp) {
  $lanIp = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
    Where-Object {
      $_.IPAddress -notlike '127.*' -and
      $_.IPAddress -notlike '169.254.*' -and
      $_.PrefixOrigin -ne 'WellKnown'
    } |
    Sort-Object InterfaceMetric |
    Select-Object -First 1 -ExpandProperty IPAddress
}
if (-not $lanIp) { $lanIp = '127.0.0.1' }
$serverUrl = "ws://${lanIp}:${port}/ws/agent"

@"
namespace YaoyangAgent
{
    internal static class ServerDefaults
    {
        public const string ServerUrl = "$serverUrl";
    }
}
"@ | Set-Content -Path $defaults -Encoding UTF8

New-Item -ItemType Directory -Force $outDir | Out-Null

Write-Host "Compiler: $csc"
Write-Host "Default server: $serverUrl"

& $csc /nologo /target:exe /platform:anycpu /optimize+ /unsafe /codepage:65001 `
  "/win32manifest:$manifest" `
  /r:System.dll /r:System.Core.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll /r:System.Web.Extensions.dll `
  "/out:$outExe" `
  $src $defaults

if ($LASTEXITCODE -ne 0) {
  throw "Build failed, exit code $LASTEXITCODE"
}

$size = [math]::Round((Get-Item $outExe).Length / 1KB, 1)
Write-Host ""
Write-Host "Build OK: $outExe ($size KB)" -ForegroundColor Green
Write-Host "Download link: http://${lanIp}:${port}/"
