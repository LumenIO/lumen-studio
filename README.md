# Lumen Studio · 插件市场与 SD 固件管理网页原型

面向 Panasonic LUMIX S5M2 V3.7 / Lumen Core ABI 生态的浏览器端工作台原型，涵盖 **LumenCore 版本探测**、**按 ABI 自动匹配并通过网页/USB 写入插件**、**SD 卡插件与 `LIST.TXT` 管理**、**SD 卡固件版本核验与写卡**，以及 **`.LMD` 内嵌元数据规范（`LMET` v1）与实时二进制解析器**。

## 在线访问与本地预览

- **在线 GitHub Pages**：https://lumenio.github.io/lumen-studio/（独立公开仓库 [`LumenIO/lumen-studio`](https://github.com/LumenIO/lumen-studio)，HTTPS 原生支持 File System Access API 与 WebSerial）
- **本地预览**：在仓库根目录启动静态服务，打开 `http://127.0.0.1:4174/`：

```sh
python3 -m http.server 4174 --bind 127.0.0.1
```

页面提供**纯净原厂 DC-S5M2 6 步装机向导**（`#/start`）与全部真实硬件通道引导，在 Chrome / Edge 桌面端原生支持**真实 SD 卡目录读写**（File System Access API）、**Wi-Fi 无线直连**（`WIFISRV.ELF`）、**WebUSB `04DA:2370` 校准备份/秒读密钥/双基线跳签**与**WebSerial CDC-ACM `04DA:FFFE` 串口握手**；Safari / Firefox / 移动端可使用**离线 `LUMIX-SD.zip` 导出**，并支持拖入任意真实 `.LMD` / `.BIN` / `.upd` 文件执行离线二进制解析。

---

## 一、LumenCore 版本四级探测策略

为兼容尚未内嵌元数据的新旧 `LUMEN.LMD`（及早期 `S5M2DK.LMD`），网页按置信度由高到低依次执行四级探测：

| 优先级 | 探测渠道 | 读取目标与字段 | 说明 |
| :---: | --- | --- | --- |
| 1 | **USB 实时内存读取** | WebSerial `04DA:FFFE` (`dq`) 或 WebUSB `04DA:2370` 读取 `LYR5 @ 0x1035A0000` (`abi_ver`, `fw_ver`, `flags`) 与 `DKLG @ 0x102A40000` | 最准确，可同时获知当前 `active_drive`（SD1/SD2）及内存中已加载插件账本 |
| 2 | **二进制 `LMET` v1 内嵌块** | 扫描 `/LUMIX/LUMEN.LMD` `.rodata` 中 4B 对齐的 `"LMET"` 魔数与 `meta_crc32`，读取 `core_abi_provided` 与 `semver` | 脱机单文件自描述，无需开机日志即可判定精确版本 |
| 3 | **开机遥测日志** | 解析 `/LUMIX/CORE.LOG` 中的 `abi=<N>`、`seg2=<0|1>`、`lyre=<0|1>`、`loaded=` | 兼容全部既有未嵌 `LMET` 的历史 Core 构建 |
| 4 | **发布指纹回退** | 计算 `LUMEN.LMD` / `S5M2DK.LMD` 整文件 CRC32 / SHA-256 匹配已知发行表 | 应对尚未开机的新卡或被删日志的旧版 Core |

---

## 二、插件内嵌元数据规范（`LMET` v1）

### 为什么嵌入 `.rodata` 而非追加文件尾？

实证 `mods/sd_loader/loader.c` 与 `mods/sd_loader/core_main.c:3870` 均对文件长度执行严格相等校验：
- Stage-1 L1 校验 `LUMEN.LMD`：`file_len == 64 + code_size` 且 `reserved == 0`；
- Stage-2 Core 校验 LMOD v2 插件：`file_len == 64 + code_size + reloc_count * 4` 且 `reserved[63:32] == 0`。

因此，将 `struct lumen_mod_meta_v1` 通过 `tools/packaging/lmet.py` 与 `tools/packaging/build_lmod.py`（自动读取各模块目录下匹配的 `meta.json` 或 `--meta` 参数）在编译期放入 `.rodata.lmet` 段（受既有 LMOD 内层 CRC32 覆盖，同时自带独立 `meta_crc32` 防常量误匹配），具备三项工程优势：
1. **零 NAND 重刷**：不需要改动已刷入机身的 Stage-1 L1 `sd_loader`。
2. **向后兼容旧版 Core**：旧版 ABI v8–v15 `LUMEN.LMD` 直接把 `.rodata` 当作常规只读数据加载，无任何兼容性破坏。
3. **单文件自描述**：哪怕用户手工拷入单枚 `.LMD` 且无任何 JSON 伴生文件，网页市场与机内管理器都能在 `< 1 ms` 内解析其完整身份、版本、依赖与互斥信息。

### 核心字段一览（固定头 96 B + 相对偏移 UTF-8 字符串池）

| 偏移 | 类型 | 字段 | 用途 |
| --- | --- | --- | --- |
| `0x00` | `u32` | `magic` | `"LMET"` (`0x54454D4C`) |
| `0x04` | `u16` | `meta_ver` / `total_size` | 协议版本 (`1`) 与完整区块字节数（4B 对齐） |
| `0x08` | `u32` | `meta_crc32` | 覆盖 `[0x0C .. total_size)` 的 IEEE CRC32 |
| `0x0C` | `u8[4]` | `role`, `verify_tier`, `category`, `load_priority` | 角色（Core/Service/Plugin）、实证等级（`hw_verified`/`qemu_verified`/`experimental`）、机内分类、`LIST.TXT` 自动拓扑排序权重 |
| `0x10` | `u32` | `semver` | 语义化版本 `(major<<20)\|(minor<<10)\|patch` |
| `0x14` | `u16[4]` | `core_abi_min`, `core_abi_max`, `core_abi_provided`, `target_fw_ver` | Core ABI 兼容区间；`LUMEN.LMD` 在 `core_abi_provided` 声明自身 ABI |
| `0x1C` | `u32` | `target_models` | 机型位掩码：`S5M2` / `S5M2X` / `S9` / `S1M2E` |
| `0x20` | `u32` | `fw_req_flags` | 底层固件能力依赖：`FOCUSPLUS_8SLOT` / `USBSSD_NATIVE` / `WIFI_SHMBOOT` / `EXT_TIER2` |
| `0x24` | `u32` | `plugin_flags` | `GUARDED_SETTING` / `DEFAULT_OFF` / `LOCKED_IF_DEP` / `HOTPUSH_SAFE` |
| `0x28` | `char[16]` | `plugin_id` | 严格 8.3 大写文件主干（≤8 字符） |
| `0x38` | `char[8]` | `git_commit` | 构建源码短提交哈希 |
| `0x40` | `u32` | `build_timestamp` | UTC Unix 时间戳 |
| `0x44` | `u16[14]` | `str_offsets` | 相对偏移/长度表：`title_zh`, `title_en`, `summary`, `requires`, `conflicts`, `aux_files`, `menu_path` |

---

## 三、SD / Wi-Fi / USB 多通道写卡设计

| 通道 | 协议 / API | 能力边界 | 安全护栏与限制 |
| --- | --- | --- | --- |
| **SD 读卡器 / 相机 USB 存储模式** | File System Access API (`showDirectoryPicker`) | 读写与删除 `/LUMIX/LUMEN.LMD`、`/LUMIX/MODS/*.LMD`、`LIST.TXT`、配套文件（`.cube`/`.raw`/`REID.BIN`/`FACE.BIN`/`HUMAN8.VPM`/`WIFISRV.ELF`）及根目录 **170.9 MB `.BIN` / `MC8223.upd` 完整固件**；支持空白卡一键初始化向导、卡上固件全量 CRC32 流式回读校验与 `UD_A/UD_B/LIST.TXT/CORE.LOG` 一键 ZIP 备份 | 4 MiB 分块流式写入并强制逐字节回读校验 IEEE CRC32；硬拦截删除 `UD_A.BIN`/`UD_B.BIN`/`LUMEN.LMD`/`WIFI.CFG`/`DCIM` 与写入 129,024 B 含密钥 `SD.DAT`；删除插件前强制反向依赖校验 |
| **Wi-Fi 无线直连 (`WIFISRV.ELF`)** | HTTP/1.1 + Bearer PIN (`http://192.168.54.1:8765`, 已开 `CORS *` + `Private-Network`) | **与 USB / SD 卡全功能对等**：ABI v15 全量遥测（`/api/v1/info` + 64 槽 `/api/v1/ledger`）；SD 全量清点、目录列举、读取 `LIST.TXT`/`CORE.LOG` 与白名单删除（`/api/v1/sd/{info,list,get,delete}`）；`.LMD` 热推与持久化（`/api/v1/push`）；无线更新 `LUMEN.LMD`/`WIFISRV.ELF`（`/api/v1/update`）；**256 KiB 分块零堆流式推送 170.9 MB 根目录 `.BIN` / `MC8223.UPD` 固件**（`/api/v1/fw/{begin,chunk,commit,abort,status}`） | 首块即验 `UPD\0`、`"MC8223\0"` 与版本门槛（`.BIN >= 0x0380`、`MC8223.UPD == 0x0374`）；硬拦截 `SD.DAT` 与敏感文件（`WIFI.CFG` / `DCIM` / `LUMEN.LMD` / `UD_A/B`）；提交阶段强制 256 KiB 流式回读校验全文件与正文 CRC32，异常自动 `DFS_Delete` 清理 |
| **USB CDC-ACM (`04DA:FFFE`)** | WebSerial API（需启用 `USBCDC.LMD`） | 实时读取 `LYR5`/`DKLG` 探测 Core ABI；`WRITE_EN=1` 时支持 `LYRE_CMD_HOTLOAD` 免拔卡 RAM 热推 | 复用 `lyre_host.py` 严格白名单：仅允许 `version`/`dq`/`eq`，写地址硬锁定在 `0x1035A0000..0x103600000`，硬拦截 `write_rom`/`write_fix`/`write_ow`/`erase` |
| **USB 服务模式 (`04DA:2370`)** | WebUSB（`[Playback] + [AF-ON]` 开机 2 秒直连；macOS 免驱，Windows 附带一键 WinUSB 驱动包，Linux 附带 udev 规则） | **macOS / Windows / Linux Chrome & Edge 浏览器直连双基线跳签**（1:1 复刻 `tools/recovery/s5m2_sig_unlock.py`，含浏览器内 4/4 离线协议自检）与 **出厂校准数据（EEPROM）严格只读 `0x75` 免拔卡备份**（`ADJUST` `0x4_0F850000` / `FIX` `0x4_0F870000` / `OW` `0x4_0F810000` / `TEMP` `0x4_15D5A1B0`，支持断点续传与 SHA-256 ZIP 归档） | 自动识别误连普通 USB 模式 (`04DA:2382`)；严格零重试 + V3.7 代码基线硬门控 + 单地址白名单（仅允许 `0x07C4400D` 写 `0/1`）；校准备份路径绝不发送任何写帧 |
| **首次刷入风险提示与校准归档** | 浏览器 `localStorage` (`lumen.studio.safety.v1`) + SD 卡 `ROM BACKUP` 解析器 | 首次执行跳签或写入非恢复固件前自动弹窗提醒风险并核验是否已备份出厂校准数据；支持自动扫描真实 SD 卡根目录或导入本地 `S5M2A/F/U/K/X.TXT`（1:1 复刻 `eeprom_parse.py`），一键校验并导出含 `raw/*.TXT`、`bin/*.bin`、`MANIFEST.json` 与 `SHA256SUMS.txt` 的离线 ZIP 备份包 | 本机记录刷过一次后不再重复打扰，支持随时一键「重置首次提示」；备份包内置机身序列号隐私警示，严禁公开分享 |
| **Windows / Linux 驱动包 (`drivers/`)** | 网页一键打包 `Lumen-S5M2-WinUSB-Driver.zip`（纯文本脚本 + INF，零未知二进制） | Windows 10/11 一键向导为 `04DA:2370` 绑定系统内置 `WinUSB` 并写入 WebUSB 必需的 `DeviceInterfaceGUIDs`（兼容 Secure Boot，支持一键调用官方 Zadig 2.9 或零下载系统内置 `WinUsb Device`，附 `04DA:FFFE` CDC INF 与一键无痕卸载脚本）；Linux 提供 `99-lumen-s5m2.rules` | `.bat` 严格采用 CRLF 无 BOM、`.ps1` 采用 CRLF + UTF-8 BOM（兼容 Windows PowerShell 5.1 中文输出）、`.rules` 采用 LF；仓库零 `.exe`/`.sys`/`.dll` 二进制 |
| **V3.7 纯 L1 浏览器原地补丁 (`l1_patcher.js`)** | 纯 JS 5 轮 AES-128-CBC + LZ4-HC 压缩 + 原生 `DecompressionStream` `.zip` 解包 + 公开开源 `registry/l1_patch.json` | **严格仅限松下官方 DC-S5M2 V3.7 (`0x0374`)**：提供松下官网直达入口，支持用户直接拖入官网下载的 `S5m2_V37.zip`（浏览器内存自动解压验真，无需手动解压）或 `S5m2_V37.bin`（可选缓存在本机浏览器 IndexedDB 下次免重拖），配合 **方案 1（WebUSB `04DA:2370` ~20 ms 从用户本机 DRAM `0x4_0F9E6B90` 只读提取密钥）** 与 **方案 2（离线手填 32 位 Hex 或拖入本地 `.txt`/`KEYS.md` 兜底）**，浏览器本地约 3 秒原地生成经 LZ4/AES-5 双回环与引导链核验的 `S5M2_V38.BIN`（仅改 `#6 compress_pr` 与 `#18 eep_fix=1`，`01_loader1` 与 `05_program` 0 字节改动） | 公开仓库与网页 0 松下代码、0 原厂固件整包、0 明文密钥；密钥按公开 SHA-256 校验且仅驻留内存（不打印、不上传、不写 `localStorage`/IndexedDB），支持一键清零；非官方 V3.7 文件直接拦截 |
| **离线 SD 卡包导出** | 浏览器纯 JS PKZIP (`LUMIX-SD.zip`) | 适用于 Safari / Firefox / 移动端或读卡器离线拷卡：一键校验并打包真实 `LUMEN.LMD`、`WIFISRV.ELF`、所选开源 `.LMD` 与拓扑排序 `LIST.TXT` | 同源 `./dist/` 拉取并强制核对 SHA-256 与 LMOD/LMET 完整性；严禁混入含原厂资产的 `CINEA2.LMD` / `LOGC3.LMD` |

---

## 四、文件结构

- [index.html](index.html) — 3 栏原生桌面级 SPA 入口（纯净机身 6 步装机向导 `#/start` / 探索插件 / 机内预览 / 已装与队列 / SD 固件刷写 / 二进制检测）
- [styles.css](styles.css) & [lumen_screen.css](lumen_screen.css) — 工作台样式 + 1:1 复刻自 `docs/01-specs/design/` 的实机 960×640 `cqw` 界面样式与 OpenVG 图标（使用宿主系统无衬线字体渲染，不随仓库分发商业字库）
- [lumen_vm.js](lumen_vm.js) — 浏览器端纯 JS AArch64 整数沙箱虚拟机（`LumenCoreVM`），直接运行真实 `.LMD` 机器码并拦截 `osd_register_page`、`osd_mount`、`osd_register_hud`、`osd_register_overlay`、`ps_mgr->register_style` 与实时 `get_item()`/`on_action()` 回调
- [extracted_hooks.js](extracted_hooks.js) — 由 `node tools/extract_lumen_hooks.mjs` 通过 `LumenCoreVM` 从 22 枚真实 `.LMD` 二进制自动提取的 Core ABI v15 菜单/钩子快照（零硬编码）
- [camera_preview.js](camera_preview.js) — 100% 钩子驱动的 S5M2 3:2 机内界面渲染器（复刻 `s5m2_ui_mount.h` 分类排序、子页、内联行、分段器、多行抽屉与中英切换，支持拖入任意新 `.LMD` 实时适配）
- [catalog.js](catalog.js) — 全量 24 枚官方 L3 插件目录与动态 `registry/index.json` + `registry/studio_sync.json` 水合加载器、多版本 Core 记录与 `LMET` v1 规范定义
- [binary_inspect.js](binary_inspect.js) — 浏览器端真实 `LMOD v1/v2`、`LMET v1`、`UPD\0`（含 `01_loader1` SHA-256 与引导空项门禁）解析器、WebUSB `04DA:2370` 双基线跳签协议与离线自检、Windows 驱动包打包器、真实二进制 SHA-256 拉取、纯 JS `LUMIX-SD.zip` / KV 备份打包器及 4 MiB 流式 SD / Wi-Fi / WebSerial 适配器
- [drivers/](drivers/) — 透明零二进制的 Windows 10/11 WinUSB (`04DA:2370`) + CDC (`04DA:FFFE`) 一键配置脚本、INF、卸载脚本与 Linux `udev` 规则（网页自动按 CRLF/BOM 规范打包为 `Lumen-S5M2-WinUSB-Driver.zip`）
- [app.js](app.js) — 版本匹配引擎、依赖拓扑排序、互斥与反向依赖护栏、空白 SD 卡向导、配套文件路由、CI 同步台账与多视图交互控制器

---

## 五、Lumen Tag / Release 与单插件独立发布同步机制

`LumenIO/lumen` 支持**两种 CI 自动同步与发布路径**，并严格为每个可直下插件保留其各自最新的 Release：

1. **整包 Release / `v*` 标签（`.github/workflows/sync-studio.yml`）**：零固件构建 `LUMEN.LMD`、`WIFISRV.ELF`、`LCK_SVC.LMD` 与 20 枚纯源码/系统服务插件（若 Release 附带 `Lumen-SD.zip`，同步导入合规的 `REC_MGR.LMD`），自动更新 `registry/l1_patch.json` 与 `extracted_hooks.js`；若某插件已有独立 `plugin/<ID>-v*` Release（且版本更新或二进制未变）或曾发布过合规资产（如 `REC_MGR.LMD`），全量同步会**保留其最新 Release 元数据与下载地址**。
2. **单插件 Tag 独立发布（`.github/workflows/plugin-release.yml`）**：对任意 21 枚 CI 可直下插件推送 `plugin/<PLUGIN_ID>-v<VERSION>` 标签（如 `plugin/SDBENCH-v1.0.0`）或手动触发 workflow，CI 自动编译该插件并发布独立 GitHub Release（附 `<PLUGIN_ID>.LMD` 与 SHA-256），同时仅增量更新 `LumenIO/lumen-studio` 中该插件的 `registry/plugins/<ID>.json`、`lumen-builds` 资产与合并 `CHECKSUMS.txt`，**完整保留其余全部插件各自的最新 Release**。
3. **需本地编译插件引导（`CINEA2` / `LOGC3` / 可选 `REC_MGR`）**：含原厂色彩/规格资产的插件绝不在公开 CI 分发；Studio 市场提供「需本地编译」筛选与分平台（macOS / Linux / Windows WSL2）交互式编译向导，内置按需快速解密（`upd_extract.py --targets ... --decompress-pr`）、`lumen-build build` 命令与直拖 `.LMD` 导入写卡闭环。

---

## 许可证

本仓库以 [MIT License](LICENSE) 开源发布，不包含任何松下官方固件二进制、商业字库或解密密钥。
