@echo off
chcp 65001 >nul
title Lumen Studio — USB 驱动状态只读诊断 (04DA:2370 / 04DA:FFFE)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Install-Lumen-WinUSB.ps1" -CheckOnly
echo.
pause
