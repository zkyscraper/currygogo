@echo off
chcp 65001 >nul
cd /d "%~dp0"
title 离线备份苦力狗工厂

powershell -NoProfile -ExecutionPolicy Bypass -Command "$bak='F:\周少聪\苦力怕工厂-备份'; New-Item -ItemType Directory -Force -Path $bak | Out-Null; $f=Join-Path $bak ('currygogo-' + (Get-Date -Format 'yyyy-MM-dd-HHmm') + '.bundle'); git bundle create $f main; if($LASTEXITCODE -eq 0){ $mb=[math]::Round((Get-Item $f).Length/1MB,1); Write-Host ''; Write-Host ('备份完成：' + $f + '  (' + $mb + ' MB)') -ForegroundColor Green; Write-Host '把这个文件丢到网盘/U 盘就是一份完整备份，不需要网络。' } else { Write-Host '备份失败，把上面的文字截图发给 DSH。' -ForegroundColor Red }"

echo.
pause
