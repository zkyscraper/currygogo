@echo off
setlocal
cd /d "%~dp0agent\dist"
if not exist YaoyangAgent.exe (
  echo Host agent not found. Run build-agent.bat in the project root first.
  pause
  exit /b 1
)
YaoyangAgent.exe %*
pause
