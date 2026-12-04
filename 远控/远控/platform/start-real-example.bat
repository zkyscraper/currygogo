@echo off
setlocal
cd /d "%~dp0.."
node platform\agent.js --node-id node-real-01 --name "真实工作站 02" --caps blender,render --command "%~dp0demo-runner.bat" --cwd "%CD%" --out "%~dp0data\agent-out"
pause
