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

if not exist cloudflared.exe (
  echo [提示] 未找到 cloudflared.exe。
  echo 请从 https://github.com/cloudflare/cloudflared/releases 下载 Windows 版 cloudflared-windows-amd64.exe，
  echo 重命名为 cloudflared.exe 放到本文件夹后再运行本脚本。
  pause
  exit /b 1
)

echo 正在启动游戏服务...
start /b node server.js

echo 正在创建公网隧道（约需 5-10 秒）...
if exist tunnel.log del tunnel.log
start "cloudflared 隧道" /min cmd /c "cloudflared.exe tunnel --url http://localhost:3000 > tunnel.log 2>&1"

set U=
:wait
timeout /t 2 /nobreak >nul
if not defined U (
  for /f "tokens=2 delims=|" %%a in ('findstr /R /C:"https://[a-zA-Z0-9.-]*trycloudflare.com" tunnel.log 2^>nul') do (
    if not "%%a"=="" if not defined U set "U=%%a"
  )
)
if defined U goto ready
goto wait

:ready
set "U=%U: =%"
echo.
echo ============================================================
echo  主持大屏：%U%/host
echo  玩家入口：%U%/play
echo ============================================================
start "" "%U%/host"
echo.
echo 服务已在后台运行，不要关闭本窗口；聚会结束后直接关窗即可。
pause
