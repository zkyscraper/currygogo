@echo off
chcp 65001 >nul
cd /d "%~dp0"
title 把苦力狗工厂备份到 GitHub

echo ============================================
echo   推送到 GitHub：zkyscraper/currygogo
echo ============================================
echo.
echo 注意：GitHub 在国内经常连不上。
echo 如果下面报 "Connection was reset"，请先打开代理 / VPN 再双击本文件。
echo.

git push -u origin main

if errorlevel 1 (
  echo.
  echo --------------------------------------------
  echo  推送失败。要么没开代理，要么还没登录 GitHub。
  echo  把这段文字截图发给 DSH 即可。
  echo --------------------------------------------
) else (
  echo.
  echo --------------------------------------------
  echo  推送成功！以后改完再双击这个文件就行。
  echo --------------------------------------------
)
echo.
pause
