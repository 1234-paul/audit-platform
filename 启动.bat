@echo off
chcp 65001 >nul
title 审计智能平台
cd /d "%~dp0"

echo ========================================
echo   审计智能平台 · 启动器
echo ========================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [错误] 未找到 Node.js
  echo 请先安装：https://nodejs.org/
  echo.
  pause
  exit /b 1
)

echo [1/3] Node 版本
node --version
echo.

if not exist "node_modules" (
  echo [2/3] 首次运行，正在安装依赖...
  call npm install
  if errorlevel 1 (
    echo [错误] 依赖安装失败
    pause
    exit /b 1
  )
) else (
  echo [2/3] 依赖已就绪
)
echo.

echo [3/3] 启动服务
echo.
echo   访问地址： http://127.0.0.1:8777
echo   停止服务： Ctrl+C
echo.
echo ========================================
echo.

start "" http://127.0.0.1:8777
node server.js

echo.
echo 服务已停止
pause