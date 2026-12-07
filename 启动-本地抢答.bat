@echo off
chcp 65001 >nul
cd /d %~dp0

where node >nul 2>nul
if errorlevel 1 (
  echo [错误] 未检测到 Node.js，请先安装 Node.js 18 或以上版本：https://nodejs.org/
  pause
  exit /b 1
)

if not exist node_modules (
  echo 首次运行，正在安装依赖（只需一次）...
  call npm install
)

set LAN=
for /f "tokens=2 delims=:" %%a in ('ipconfig ^| findstr /C:"IPv4"') do if not defined LAN set "LAN=%%a"
set "LAN=%LAN: =%"
if defined LAN (
  echo 局域网大屏地址：http://%LAN%:3000/host
  start "" "http://%LAN%:3000/host"
) else (
  echo 未取到局域网 IP，按 localhost 打开大屏。
  start "" "http://localhost:3000/host"
)

node server.js
pause
