<#
.SYNOPSIS
    Lumen Studio — 卸载 04DA:2370 自定义 WinUSB 绑定并清理 DeviceInterfaceGUIDs
#>
$ErrorActionPreference = "Continue"
$VidPidSvc = "VID_04DA&PID_2370"
$WebUsbGuid = "{9B5F8B21-6C4E-4B18-8E3A-04DA23700001}"

$id = [Security.Principal.WindowsIdentity]::GetCurrent()
$p  = New-Object Security.Principal.WindowsPrincipal($id)
if (-not $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Start-Process powershell.exe -Verb RunAs -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$($MyInvocation.MyCommand.Path)`""
    exit 0
}

Write-Host "[Lumen] 正在清理 04DA:2370 WebUSB 注册表项与自定义驱动..." -ForegroundColor Cyan
$devs = Get-PnpDevice -ErrorAction SilentlyContinue | Where-Object { $_.InstanceId -match $VidPidSvc }
foreach ($d in $devs) {
    $dp = "HKLM:\SYSTEM\CurrentControlSet\Enum\$($d.InstanceId)\Device Parameters"
    if (Test-Path $dp) {
        $cur = @((Get-ItemProperty -Path $dp -Name DeviceInterfaceGUIDs -ErrorAction SilentlyContinue).DeviceInterfaceGUIDs)
        $remain = @($cur | Where-Object { $_ -and $_ -ne $WebUsbGuid })
        if ($remain.Count -eq 0) {
            Remove-ItemProperty -Path $dp -Name DeviceInterfaceGUIDs -ErrorAction SilentlyContinue
        } else {
            New-ItemProperty -Path $dp -Name DeviceInterfaceGUIDs -PropertyType MultiString -Value $remain -Force | Out-Null
        }
        Write-Host "  [OK] 已清理 $($d.InstanceId) 的 DeviceInterfaceGUIDs" -ForegroundColor Green
    }
    pnputil /remove-device "$($d.InstanceId)" | Out-Null
}

# Remove any OEM INF installed specifically for lumen_s5m2_winusb / lumen_s5m2_cdc
$oemLines = pnputil /enum-drivers 2>$null | Out-String
foreach ($blk in ($oemLines -split "(\r?\n){2,}")) {
    if ($blk -match "lumen_s5m2_(winusb|cdc)\.inf" -and $blk -match "(oem\d+\.inf)") {
        $oem = $Matches[1]
        Write-Host "  [Lumen] 正在卸载 $oem..." -ForegroundColor Yellow
        pnputil /delete-driver $oem /uninstall /force | Out-Null
    }
}

Write-Host "[完成] 已恢复默认驱动状态，请重新插拔 USB 设备。" -ForegroundColor Green
