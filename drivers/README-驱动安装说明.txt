======================================================================
Lumen Studio · LUMIX S5M2 (04DA:2370 / 04DA:FFFE) USB 驱动配置说明
======================================================================

一、Windows 10 / 11（Chrome / Edge 浏览器 WebUSB 跳签必需）
----------------------------------------------------------------------
因为松下服务模式 (VID 0x04DA / PID 0x2370) 属于厂商自定义 Vendor Class
且未内嵌微软 WCID 描述符，Windows 默认不会为它加载 WinUSB 驱动，导致
Chrome / Edge 的 WebUSB 无法打开设备。

配置步骤：
  1. 相机先拔线关机 -> 按住 [Playback] + [AF-ON] 开机约 2 秒松手 -> 插上 USB 线。
     （注意：若直接普通开机插线会枚举为 04DA:2382，不是服务模式！）
  2. 双击运行本目录中的「双击一键配置WinUSB驱动.bat」（会弹出管理员 UAC 授权）。
  3. 推荐按提示选 [1]（使用官方签名 Zadig 2.9 绑定 WinUSB，完美支持安全启动
     Secure Boot），或选 [2]（免下载，直接选用 Windows 系统自带的 WinUsb Device），
     绑定后脚本会自动写入 Chrome WebUSB 必需的 DeviceInterfaceGUIDs 并重载设备。
  4. 看到提示「已就绪」后，回到 Lumen Studio 网页的「SD 固件刷写」页面：
     先点「只读检测双基线」核验 V3.7 代码位，再点「执行跳签 (写 0x0001)」。
  5. 跳签成功后【切勿关机】，直接拔掉 USB 线，进相机菜单刷新基座固件。

关于 USBCDC.LMD (04DA:FFFE) 串口驱动：
  - 标准版 Windows 10/11 已自带微软 usbser.sys，插入即自动识别 COM 口；
  - 若使用精简版系统无法识别，可通过本包附带的 lumen_s5m2_cdc.inf 手动指定。

二、macOS（Chrome / Edge 桌面版）
----------------------------------------------------------------------
  - 免装任何驱动！macOS 不会抢占 Vendor Class (04DA:2370)，Chrome / Edge
    的 WebUSB 与 WebSerial 可直接通信。
  - 注意：使用网页跳签时请勿同时运行 Python libusb 命令行工具占用设备。
  - Safari / Firefox 不支持 WebUSB 与 File System Access API，请使用 Chrome / Edge。

三、Linux（Chrome / Edge / Chromium）
----------------------------------------------------------------------
  执行以下两条命令安装 udev 规则后重新插拔 USB：
    sudo cp linux/99-lumen-s5m2.rules /etc/udev/rules.d/
    sudo udevadm control --reload-rules && sudo udevadm trigger

四、安全声明
----------------------------------------------------------------------
  - 本驱动工具包全部为纯文本可审计脚本与微软原生 WinUSB / USBSER 配置，
    不含任何闭源二进制驱动或密钥；所有脚本均以 MIT 协议开源。
  - 卸载恢复默认驱动：双击「卸载恢复默认驱动.bat」即可。
