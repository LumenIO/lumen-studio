<#
.SYNOPSIS
    Lumen Studio — Windows 10/11 WebUSB WinUSB 驱动配置与诊断工具 (LUMIX S5M2 04DA:2370 / 04DA:FFFE)
.DESCRIPTION
    为 Chrome / Edge 的 WebUSB（04DA:2370 服务模式双基线跳签）和 WebSerial（04DA:FFFE USBCDC）
    检查并配置 Microsoft 原生 WinUSB 驱动与 DeviceInterfaceGUIDs 注册表项。
    支持：
      1) 自动检测 04DA:2370（服务模式）、04DA:2382（误进普通模式提示）与 04DA:FFFE（CDC 串口）；
      2) 自动写入 WebUSB 必需的 DeviceInterfaceGUIDs 并重载 PnP 节点；
      3) 若尚未绑定 WinUSB，引导通过官方签名 Zadig 2.9 或 Windows 原生设备管理器 WinUsb Device 完成绑定（兼容 Secure Boot）。
#>
[CmdletBinding()]
param(
    [switch]$CheckOnly,
    [switch]$AutoGuid
)

$ErrorActionPreference = "Stop"
$VidPidSvc    = "VID_04DA&PID_2370"
$VidPidNormal = "VID_04DA&PID_2382"
$VidPidCdc    = "VID_04DA&PID_FFFE"
$WebUsbGuid   = "{9B5F8B21-6C4E-4B18-8E3A-04DA23700001}"
$ZadigUrl     = "https://github.com/pbatard/libwdi/releases/download/v1.5.1/zadig-2.9.exe"
$ScriptDir    = Split-Path -Parent $MyInvocation.MyCommand.Path

function Test-IsAdmin {
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    $p  = New-Object Security.Principal.WindowsPrincipal($id)
    return $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

if (-not $CheckOnly -and -not (Test-IsAdmin)) {
    Write-Host "[Lumen] 正在请求管理员权限以配置 Windows USB 驱动..." -ForegroundColor Yellow
    $argList = "-NoProfile -ExecutionPolicy Bypass -File `"$($MyInvocation.MyCommand.Path)`""
    if ($AutoGuid) { $argList += " -AutoGuid" }
    Start-Process powershell.exe -Verb RunAs -ArgumentList $argList
    exit 0
}

function Get-LumixUsbState {
    $all = Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue | Where-Object {
        $_.InstanceId -match "VID_04DA"
    }
    $svc    = @($all | Where-Object { $_.InstanceId -match $VidPidSvc })
    $normal = @($all | Where-Object { $_.InstanceId -match $VidPidNormal })
    $cdc    = @($all | Where-Object { $_.InstanceId -match $VidPidCdc })
    return [pscustomobject]@{
        Service = $svc
        Normal  = $normal
        Cdc     = $cdc
        All     = @($all)
    }
}

function Get-DeviceServiceAndGuid([string]$InstanceId) {
    $regBase = "HKLM:\SYSTEM\CurrentControlSet\Enum\$InstanceId"
    $svcName = (Get-ItemProperty -Path $regBase -Name Service -ErrorAction SilentlyContinue).Service
    $dpPath  = Join-Path $regBase "Device Parameters"
    $guids   = (Get-ItemProperty -Path $dpPath -Name DeviceInterfaceGUIDs -ErrorAction SilentlyContinue).DeviceInterfaceGUIDs
    return [pscustomobject]@{
        Service = $svcName
        Guids   = $guids
        DpPath  = $dpPath
    }
}

function Ensure-WebUsbGuid([string]$InstanceId) {
    $info = Get-DeviceServiceAndGuid $InstanceId
    if (-not (Test-Path $info.DpPath)) {
        New-Item -Path $info.DpPath -Force | Out-Null
    }
    $cur = @($info.Guids)
    if ($cur -notcontains $WebUsbGuid) {
        $next = @($cur | Where-Object { $_ }) + $WebUsbGuid
        New-ItemProperty -Path $info.DpPath -Name "DeviceInterfaceGUIDs" -PropertyType MultiString -Value $next -Force | Out-Null
        Write-Host "  [OK] 已写入 DeviceInterfaceGUIDs = $WebUsbGuid" -ForegroundColor Green
        try {
            Disable-PnpDevice -InstanceId $InstanceId -Confirm:$false -ErrorAction Stop | Out-Null
            Start-Sleep -Milliseconds 600
            Enable-PnpDevice  -InstanceId $InstanceId -Confirm:$false -ErrorAction Stop | Out-Null
            Write-Host "  [OK] 已自动重载 USB 设备节点，Chrome / Edge WebUSB 即刻生效" -ForegroundColor Green
        } catch {
            Write-Host "  [提示] 请拔掉并重新插一次相机 USB 线（不要关机）以刷新驱动接口" -ForegroundColor Yellow
        }
    } else {
        Write-Host "  [OK] DeviceInterfaceGUIDs 已存在：$WebUsbGuid" -ForegroundColor Green
    }
}

function Show-Status($st) {
    Write-Host ""
    Write-Host "=================================================================" -ForegroundColor Cyan
    Write-Host "  Lumen Studio · Windows WebUSB (04DA:2370) 驱动检测报告" -ForegroundColor Cyan
    Write-Host "=================================================================" -ForegroundColor Cyan

    if ($st.Service.Count -gt 0) {
        foreach ($d in $st.Service) {
            $info = Get-DeviceServiceAndGuid $d.InstanceId
            $isWinUsb = ($info.Service -match "^WinUSB$")
            $hasGuid  = ($null -ne $info.Guids -and @($info.Guids).Count -gt 0)
            Write-Host "[服务模式 04DA:2370] 已连接: $($d.FriendlyName)" -ForegroundColor Green
            Write-Host "  InstanceId : $($d.InstanceId)"
            Write-Host "  当前驱动   : $(if ($info.Service) { $info.Service } else { '(未绑定)' })  状态=$($d.Status)"
            Write-Host "  WebUSB GUID: $(if ($hasGuid) { ($info.Guids -join ', ') } else { '(缺失)' })"
            if ($isWinUsb -and $hasGuid) {
                Write-Host "  结论       : 已就绪！可直接回到 Chrome / Edge 点击「只读检测双基线」与「执行跳签」" -ForegroundColor Green
            } elseif ($isWinUsb -and -not $hasGuid) {
                Write-Host "  结论       : 已绑定 WinUSB，仅缺少 DeviceInterfaceGUIDs（本脚本可一键补齐）" -ForegroundColor Yellow
            } else {
                Write-Host "  结论       : 尚未绑定 WinUSB 驱动（Chrome WebUSB 无法打开此设备）" -ForegroundColor Red
            }
        }
    } elseif ($st.Normal.Count -gt 0) {
        Write-Host "[误进普通模式 04DA:2382] 检测到普通 Tether/PTP 模式，并非服务模式！" -ForegroundColor Red
        Write-Host "  操作指南: 请拔掉 USB 线并关机 -> 按住 [Playback] + [AF-ON] 开机约 2 秒松手 -> 再插 USB" -ForegroundColor Yellow
    } else {
        Write-Host "[未检测到 04DA:2370] USB 口当前未发现 LUMIX 服务模式设备。" -ForegroundColor Yellow
        Write-Host "  操作指南: 相机拔线关机 -> 按住 [Playback] + [AF-ON] 开机约 2 秒松手 -> 直连电脑 USB" -ForegroundColor Gray
    }

    if ($st.Cdc.Count -gt 0) {
        foreach ($c in $st.Cdc) {
            $ci = Get-DeviceServiceAndGuid $c.InstanceId
            Write-Host "[USB CDC 04DA:FFFE] 已连接: $($c.FriendlyName) | 驱动=$($ci.Service) | 状态=$($c.Status)" -ForegroundColor Cyan
        }
    }
    Write-Host ""
}

$state = Get-LumixUsbState
Show-Status $state

if ($CheckOnly) {
    exit 0
}

# If 04DA:2370 is already bound to WinUSB, ensure GUID and finish immediately!
if ($state.Service.Count -gt 0) {
    $allReady = $true
    foreach ($d in $state.Service) {
        $info = Get-DeviceServiceAndGuid $d.InstanceId
        if ($info.Service -match "^WinUSB$") {
            Ensure-WebUsbGuid $d.InstanceId
        } else {
            $allReady = $false
        }
    }
    if ($allReady) {
        Write-Host "[完成] 04DA:2370 WinUSB + WebUSB GUID 已全部就绪！" -ForegroundColor Green
        exit 0
    }
}

if ($AutoGuid) {
    Write-Host "[提示] 未检测到已绑定 WinUSB 的 04DA:2370 设备，请先完成 WinUSB 绑定。" -ForegroundColor Yellow
    exit 1
}

Write-Host "请选择 Windows 10/11 WinUSB 驱动绑定方式（兼容安全启动 Secure Boot）：" -ForegroundColor White
Write-Host "  [1] 推荐：启动官方签名 Zadig 2.9 绑定 WinUSB（若本地无程序则自动下载/winget）"
Write-Host "  [2] 免下载：打开设备管理器，手动选用 Windows 原生 WinUsb Device，再由本脚本自动补齐 GUID"
Write-Host "  [3] 开发者：使用 pnputil 安装附带的 lumen_s5m2_winusb.inf / lumen_s5m2_cdc.inf"
Write-Host "  [4] 重新扫描 USB 设备状态"
Write-Host "  [Q] 退出"
$choice = Read-Host "请输入选项 [1/2/3/4/Q]"

switch ($choice.ToUpper()) {
    "1" {
        $localZadig = Get-ChildItem -Path $ScriptDir -Filter "zadig*.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
        if (-not $localZadig) {
            $dlPath = Join-Path $ScriptDir "zadig-2.9.exe"
            Write-Host "[Lumen] 正在从官方仓库下载签名版 Zadig 2.9..." -ForegroundColor Cyan
            Write-Host "  URL: $ZadigUrl" -ForegroundColor Gray
            try {
                [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
                Invoke-WebRequest -Uri $ZadigUrl -OutFile $dlPath -UseBasicParsing
                $localZadig = Get-Item $dlPath
            } catch {
                Write-Host "[警告] 直接下载失败：$($_.Exception.Message)" -ForegroundColor Yellow
                if (Get-Command winget -ErrorAction SilentlyContinue) {
                    Write-Host "[Lumen] 尝试通过 winget 安装 AkeoConsulting.Zadig..." -ForegroundColor Cyan
                    winget install --id AkeoConsulting.Zadig --accept-source-agreements --accept-package-agreements
                } else {
                    Write-Host "请手动访问 https://zadig.akeo.ie/ 下载 Zadig 2.9 放到本目录后重新运行。" -ForegroundColor Red
                    exit 1
                }
            }
        }
        Write-Host ""
        Write-Host "================ Zadig 操作步骤（仅 3 步）================" -ForegroundColor Yellow
        Write-Host "1. 顶部菜单勾选 Options -> List All Devices"
        Write-Host "2. 下拉列表选中 USB ID 为 [04DA 2370] 的设备（切勿选错键盘/鼠标！）"
        Write-Host "3. 确认绿色箭头右侧目标驱动为 [WinUSB]，点击 Install / Replace Driver"
        Write-Host "==========================================================" -ForegroundColor Yellow
        if ($localZadig) {
            Start-Process -FilePath $localZadig.FullName -Wait
        } else {
            Read-Host "请在 Zadig 中完成 WinUSB 绑定后按回车继续..."
        }
        $after = Get-LumixUsbState
        foreach ($d in $after.Service) {
            $i2 = Get-DeviceServiceAndGuid $d.InstanceId
            if ($i2.Service -match "^WinUSB$") { Ensure-WebUsbGuid $d.InstanceId }
        }
        Show-Status (Get-LumixUsbState)
    }
    "2" {
        Write-Host ""
        Write-Host "====== Windows 原生签名 WinUsb Device 手动绑定步骤 ======" -ForegroundColor Yellow
        Write-Host "1. 在打开的设备管理器中找到 04DA:2370（通常在「其他设备」下带黄色感叹号）"
        Write-Host "2. 右键 -> 更新驱动程序 -> 浏览我的电脑 -> 让我从计算机上的可用驱动程序列表中选取"
        Write-Host "3. 选择「通用串行总线设备 (Universal Serial Bus devices)」->「WinUsb 设备 (WinUsb Device)」"
        Write-Host "4. 完成安装后回到本窗口按回车，脚本将自动写入 WebUSB 必需的 DeviceInterfaceGUIDs"
        Write-Host "==========================================================" -ForegroundColor Yellow
        Start-Process "devmgmt.msc"
        Read-Host "完成设备管理器操作后请按回车键继续..."
        $after = Get-LumixUsbState
        foreach ($d in $after.Service) {
            $i2 = Get-DeviceServiceAndGuid $d.InstanceId
            if ($i2.Service -match "^WinUSB$") { Ensure-WebUsbGuid $d.InstanceId }
        }
        Show-Status (Get-LumixUsbState)
    }
    "3" {
        $winInf = Join-Path $ScriptDir "lumen_s5m2_winusb.inf"
        $cdcInf = Join-Path $ScriptDir "lumen_s5m2_cdc.inf"
        if (Test-Path $winInf) {
            Write-Host "[Lumen] pnputil /add-driver `"$winInf`" /install" -ForegroundColor Cyan
            pnputil /add-driver "$winInf" /install
        }
        if (Test-Path $cdcInf) {
            Write-Host "[Lumen] pnputil /add-driver `"$cdcInf`" /install" -ForegroundColor Cyan
            pnputil /add-driver "$cdcInf" /install
        }
        Show-Status (Get-LumixUsbState)
    }
    "4" {
        Show-Status (Get-LumixUsbState)
    }
    default {
        Write-Host "已退出。"
    }
}
