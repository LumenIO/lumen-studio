@echo off
chcp 65001 >nul
title Lumen Studio — Windows WinUSB 驱动配置 (LUMIX S5M2 04DA:2370)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Install-Lumen-WinUSB.ps1"
echo.
pause
