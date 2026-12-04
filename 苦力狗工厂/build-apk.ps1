# 苦力狗工厂 APK 重新打包（DCloud 云打包，命令行）
# 用法: powershell -ExecutionPolicy Bypass -File build-apk.ps1
$ErrorActionPreference = 'Stop'

$Proj     = $PSScriptRoot
$Cli      = 'F:\HBuilderX\cli.exe'
$Cert     = 'F:\certs\klg-factory.jks'
# 签名密码不写进仓库：运行前设置环境变量 KLG_CERT_PASS
$CertPass = $env:KLG_CERT_PASS
if (-not $CertPass) { throw '请先设置环境变量 KLG_CERT_PASS（JKS 密码），不要把密码写进脚本' }
$Alias    = '__uni__56059ce'
$Pkg      = 'com.currygogo.factory'

if (-not (Test-Path $Cli))  { throw "找不到 HBuilderX 命令行: $Cli" }
if (-not (Test-Path $Cert)) { throw "找不到签名证书: $Cert" }

$manifest = Get-Content (Join-Path $Proj 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$ver = $manifest.versionName
Write-Host "开始打包 苦力狗工厂 $ver ($Pkg)" -ForegroundColor Cyan

$log = & $Cli pack --project $Proj --platform android `
    --android.packagename $Pkg `
    --android.androidpacktype 0 `
    --android.certfile $Cert `
    --android.certalias $Alias `
    --android.certpassword $CertPass `
    --android.storepassword $CertPass 2>&1
$log | ForEach-Object { Write-Host $_ }

$joined = ($log | Out-String)
if ($joined -match 'user not login') { throw 'HBuilderX 未登录，先在 HBuilderX 里登录 DCloud 账号再跑' }
if ($joined -match '请安装后再试')    { throw '缺少打包插件，在 HBuilderX 里装 launcher / app-safe-pack / amazon-corretto' }

$m = [regex]::Matches($joined, 'https://app\.liuyingyong\.cn/build/download/[0-9a-f\-]+')
if ($m.Count -eq 0) { throw "没拿到下载地址，请看上面日志" }
$url = $m[$m.Count - 1].Value

$dist = Join-Path $Proj 'dist'
New-Item -ItemType Directory -Force -Path $dist | Out-Null
$apk = Join-Path $dist "苦力狗工厂-$ver.apk"
Write-Host "下载: $url" -ForegroundColor Cyan
curl.exe -L --fail -o $apk $url
if ($LASTEXITCODE -ne 0) { throw "下载失败 (curl exit $LASTEXITCODE)" }

$size = [math]::Round((Get-Item $apk).Length / 1MB, 2)
Write-Host "完成: $apk ($size MB)" -ForegroundColor Green
