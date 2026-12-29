@echo off
chcp 65001 >nul
title Lumen Studio — 卸载恢复默认 USB 驱动
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Uninstall-Lumen-WinUSB.ps1"
echo.
pause
