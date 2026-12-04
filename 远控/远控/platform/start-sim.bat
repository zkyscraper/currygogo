@echo off
setlocal
cd /d "%~dp0.."
node platform\agent-sim.js
pause
