@echo off
setlocal
cd /d "%~dp0..\.."
if not exist "platform\dsh\bridge.config.json" (
  echo 缺少 platform\dsh\bridge.config.json
  echo 请先把 bridge.config.example.json 复制为 bridge.config.json 并修改。
  pause
  exit /b 1
)
if "%DEEPSEEK_API_KEY%"=="" (
  echo 模型调用默认走平台 LLM 网关，机房不需要填 Key。
  echo 如果平台还没配 DEEPSEEK_API_KEY，聊天/任务会返回 503，请联系管理员在服务器配置一次。
  echo.
)
node platform\dsh-bridge.js --config platform\dsh\bridge.config.json
pause
