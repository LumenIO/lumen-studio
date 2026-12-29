// Lumen Studio — Catalog, Core Releases, Firmware Packages & LMET v1 Metadata Schema
// Grounded directly in compiled .LMD LMET v1 embedded metadata (via extracted_hooks.js),
// mods/README.md, mods/build.py, mods/sd_loader/core_api.h, and docs/RELEASES.md.

import { EXTRACTED_HOOKS_META, EXTRACTED_PLUGIN_HOOKS } from './extracted_hooks.js';

export const LMET_SPEC_FIELDS = [
  { offset: '0x00', size: '4 B',  type: 'u32',      name: 'magic',             desc: '魔数 "LMET" (0x54454D4C)，用于 .rodata 4B 对齐快速扫描识别' },
  { offset: '0x04', size: '2 B',  type: 'u16',      name: 'meta_ver',          desc: '元数据协议版本（当前为 1），向后兼容扩展' },
  { offset: '0x06', size: '2 B',  type: 'u16',      name: 'total_size',        desc: '含尾部字符串池的完整 LMET 区块长度（4 字节对齐）' },
  { offset: '0x08', size: '4 B',  type: 'u32',      name: 'meta_crc32',        desc: '覆盖 [0x0C .. total_size) 的 IEEE CRC32，防止误匹配代码段常量' },
  { offset: '0x0C', size: '1 B',  type: 'u8',       name: 'role',              desc: '模块角色：0=L3 插件，1=L2 Core (LUMEN.LMD)，2=公共服务 (PS_MGR/LCK_SVC)' },
  { offset: '0x0D', size: '1 B',  type: 'u8',       name: 'verify_tier',       desc: '实证等级：0=experimental，1=qemu_verified，2=hw_verified' },
  { offset: '0x0E', size: '1 B',  type: 'u8',       name: 'category',          desc: '机内菜单分类：0=画质，1=拍摄，2=显示，3=扩展，4=底层服务' },
  { offset: '0x0F', size: '1 B',  type: 'u8',       name: 'load_priority',     desc: 'LIST.TXT 自动拓扑排序权重（10=服务，20=读表基础，40=常规，60=链式下游）' },
  { offset: '0x10', size: '4 B',  type: 'u32',      name: 'semver',            desc: '压缩语义化版本：(major<<20)|(minor<<10)|patch，例如 v2.4.1' },
  { offset: '0x14', size: '2 B',  type: 'u16',      name: 'core_abi_min',      desc: '运行所需最低 Core ABI 版本（如 6 / 11 / 12 / 15）' },
  { offset: '0x16', size: '2 B',  type: 'u16',      name: 'core_abi_max',      desc: '兼容最高 Core ABI 版本（0 表示向前兼容所有新版 Core）' },
  { offset: '0x18', size: '2 B',  type: 'u16',      name: 'core_abi_provided', desc: '仅 role=CORE 时非零：声明 LUMEN.LMD 提供的 ABI 版本（如 15）' },
  { offset: '0x1A', size: '2 B',  type: 'u16',      name: 'target_fw_ver',     desc: '目标 RTOS 基准版本号（S5M2 V3.7 = 0x0374）' },
  { offset: '0x1C', size: '4 B',  type: 'u32',      name: 'target_models',     desc: '适用机型位掩码：bit0=S5M2, bit1=S5M2X, bit2=S9, bit3=S1M2E' },
  { offset: '0x20', size: '4 B',  type: 'u32',      name: 'fw_req_flags',      desc: '底层固件能力依赖：bit0=FOCUSPLUS_8SLOT, bit1=USBSSD_NATIVE, bit2=WIFI_SHMBOOT, bit3=EXT_TIER2' },
  { offset: '0x24', size: '4 B',  type: 'u32',      name: 'plugin_flags',      desc: '插件属性位：bit0=GUARDED_SETTING, bit1=DEFAULT_OFF, bit2=LOCKED_IF_DEP, bit3=HOTPUSH_SAFE' },
  { offset: '0x28', size: '16 B', type: 'char[16]', name: 'plugin_id',         desc: '严格 8.3 大写文件主干（≤8 字符，如 REC_MGR），与 LIST.TXT 严格对应' },
  { offset: '0x38', size: '8 B',  type: 'char[8]',  name: 'git_commit',        desc: '构建源码短哈希（7 字符 ASCII + NUL）' },
  { offset: '0x40', size: '4 B',  type: 'u32',      name: 'build_timestamp',   desc: 'UTC Unix 时间戳，用于区分同版本号热修构建' },
  { offset: '0x44', size: '28 B', type: 'u16[14]',  name: 'str_offsets',       desc: '字符串池相对偏移与长度：title_zh, title_en, summary_zh, requires, conflicts, aux_files, menu_path' },
];

export const LMET_C_SNIPPET = `/* 嵌入任意 L3 插件或 LUMEN.LMD 的 .rodata 段，零 NAND 重刷，兼容既有 LMOD v1/v2 校验 */
#define LUMEN_META_MAGIC 0x54454D4Cu /* "LMET" */

enum lumen_fw_req {
    LMET_FW_FOCUSPLUS_8SLOT = (1u << 0),
    LMET_FW_USBSSD_NATIVE   = (1u << 1),
    LMET_FW_WIFI_SHMBOOT    = (1u << 2),
    LMET_FW_EXT_TIER2       = (1u << 3),
};

struct __attribute__((aligned(4), packed)) lumen_mod_meta_v1 {
    u32  magic;             /* "LMET" (0x54454D4C) */
    u16  meta_ver;          /* 1 */
    u16  total_size;        /* header (0x60) + aligned UTF-8 string pool */
    u32  meta_crc32;        /* IEEE CRC32 over [0x0C .. total_size) */
    u8   role;              /* 0=PLUGIN, 1=CORE, 2=SERVICE */
    u8   verify_tier;       /* 0=experimental, 1=qemu_verified, 2=hw_verified */
    u8   category;          /* 0=quality, 1=shoot, 2=display, 3=extensions, 4=service */
    u8   load_priority;     /* 10=service, 20=base, 40=normal, 60=downstream */
    u32  semver;            /* (major << 20) | (minor << 10) | patch */
    u16  core_abi_min;      /* e.g. 11 or 15 */
    u16  core_abi_max;      /* 0 = forward compatible */
    u16  core_abi_provided; /* LUMEN.LMD sets S5M2_CORE_API_VER (15); plugins = 0 */
    u16  target_fw_ver;     /* 0x0374 (S5M2 V3.7 RTOS base) */
    u32  target_models;     /* bit0=S5M2, bit1=S5M2X, bit2=S9 */
    u32  fw_req_flags;      /* LMET_FW_* */
    u32  plugin_flags;      /* GUARDED_SETTING | DEFAULT_OFF | LOCKED_IF_DEP | HOTPUSH_SAFE */
    char plugin_id[16];     /* 8.3 uppercase stem, e.g. "REC_MGR" */
    char git_commit[8];     /* 7-char short SHA + NUL */
    u32  build_timestamp;   /* UTC epoch seconds */
    u16  off_title_zh, len_title_zh;
    u16  off_title_en, len_title_en;
    u16  off_summary,  len_summary;
    u16  off_requires, len_requires;   /* CSV e.g. "PS_MGR" */
    u16  off_conflicts,len_conflicts;  /* CSV e.g. "REIDPLUS" */
    u16  off_aux_files,len_aux_files;  /* CSV e.g. "\\\\LUMIX\\\\REID.BIN" */
    u16  off_menu_path,len_menu_path;  /* e.g. "Lumen → 拍摄 → 视频规格与码率" */
};`;

export const FW_CAP_LABELS = {
  FOCUSPLUS_8SLOT: 'FOCUSPLUS 八槽模型底包',
  USBSSD_NATIVE:   '原生 USB-SSD 固件模块',
  WIFI_SHMBOOT:    'lumen_shmboot 双核 Linux 桩',
  EXT_TIER2:       'ABI v15 扩展内存区 (S5EX)',
};

export const VERIFY_TIERS = {
  hw_verified:   { label: '真机已验证', tone: 'ok',   rank: 2 },
  qemu_verified: { label: 'QEMU 已验证', tone: 'warn', rank: 1 },
  experimental:  { label: '实验预览',   tone: 'muted',rank: 0 },
};

export const CATEGORIES = [
  { id: 'all',        label: '全部' },
  { id: 'quality',    label: '画质与色彩' },
  { id: 'shoot',      label: '拍摄与视频' },
  { id: 'af',         label: '对焦与重识别' },
  { id: 'display',    label: '显示与取景' },
  { id: 'extensions', label: '扩展与调试' },
  { id: 'service',    label: '基础服务' },
];

// Known LumenCore (LUMEN.LMD / legacy S5M2DK.LMD) releases for version matching & fingerprinting
export const CORE_RELEASES = [
  {
    id: 'core-v0.3.0-abi15',
    version: '0.2.6',
    tag: 'v0.3.0-rc1',
    abiVer: 15,
    filename: 'LUMEN.LMD',
    targetFw: '0x0374',
    size: 199768,
    crc32: 'e5f19eac',
    sha256: '',
    distPath: 'dist/LUMEN.LMD',
    downloadUrl: 'https://github.com/LumenIO/lumen-studio/releases/download/lumen-builds/LUMEN.LMD',
    commit: '80c572f',
    verifyTier: 'hw_verified',
    releasedAt: '2026-12-29',
    hasLmet: true,
    highlights: 'ABI v15 融合底座：S5SY 动态池、六套主题与 THM1 同步、触控交互、CNTVCT 开机耗时分析与延迟 CORE.LOG、Wi-Fi STA/AP 无线切换、全屏进度条与强类型服务契约',
    features: ['S5SY 动态池', '六套主题 / THM1', 'Wi-Fi STA/AP', 'CNTVCT 开机分析', '强类型服务契约'],
  },
  {
    id: 'core-v0.2.5-abi12',
    version: '0.2.5',
    abiVer: 12,
    filename: 'LUMEN.LMD',
    targetFw: '0x0374',
    size: 108240,
    crc32: '9a41f0c2',
    sha256: '6b12c4098f32e7d190a43b557120e4d6c88192fa041277e39c11b027d44e18b2',
    commit: 'c71d8a3',
    verifyTier: 'hw_verified',
    releasedAt: '2026-12-18',
    hasLmet: false,
    highlights: 'ABI v12 稳定底座：LiveView 标签浮层、键包拦截与 REC_MGR / 原生 USB-SSD 配套',
    features: ['LiveView 标签层', '受保护设置 v6', '四分类双主题菜单'],
  },
  {
    id: 'core-v0.2.1-abi11',
    version: '0.2.1',
    abiVer: 11,
    filename: 'LUMEN.LMD',
    targetFw: '0x0374',
    size: 86416,
    crc32: '7d706b79',
    sha256: 'f6efa502223bd7bd021a66c9e540219c871230fe1100ab88c43de9811f02a451',
    commit: '9b4e112',
    verifyTier: 'hw_verified',
    releasedAt: '2026-12-13',
    hasLmet: false,
    highlights: 'ABI v11 四分类通用菜单与双主题无彩色高亮、sd.session.v1 双卡安全格式化会话',
    features: ['四分类通用挂载', '亮/深无彩色双主题', 'sd.session.v1'],
  },
  {
    id: 'core-p13-r3-abi8',
    version: '0.1.3',
    abiVer: 8,
    filename: 'LUMEN.LMD',
    targetFw: '0x0374',
    size: 66640,
    crc32: '497a7ead',
    sha256: '4f8cee74e06f939a1102a5b4e8f3c219d0a4b6789120e4c17a8b90c3f21e6a11',
    commit: '981b55c',
    verifyTier: 'hw_verified',
    releasedAt: '2026-12-11',
    hasLmet: false,
    highlights: '早期两栏极简 OSD（ABI v8），仅支持基础插件；升级新版插件前建议先热更新 LUMEN.LMD',
    features: ['两栏 OSD', 'Fn / 我的菜单入口', '服务注册 v7'],
  },
];

// Firmware packages managed for SD root (.BIN / MC8223.upd)
export const FIRMWARE_CATALOG = [
  {
    id: 'fw-s5m2-v380-full',
    filename: 'S5M2_V38.BIN',
    title: 'S5M2 V3.80 全功能融合固件（原厂 loader1）',
    tag: 'v0.2.5',
    modelId: 'MC8223',
    fwVersion: '0x0380',
    fwDisplay: 'V3.80 (基线 V3.7)',
    size: 179207168,
    crc32: '8c4f19a2',
    sha256: '3f9c42e81b70d51204a6e91c82b031f47c8e9102d4456a71e80b291a442d17c5',
    loader1Stub: 'stock-v37 (原厂无桩)',
    loader1H1: 'stock-v37',
    changedPartitions: ['program#5 (固定 rfs1)', 'compress_pr#6', 'postboot3_r#9', 'postboot1_r#12', 'eep_fix#18 (policy=1)'],
    capabilities: ['FOCUSPLUS_8SLOT', 'USBSSD_NATIVE', 'WIFI_SHMBOOT'],
    verifyTier: 'hw_verified',
    gates: {
      bootGuard: true,
      recoveryGuard: true,
      blindRecovery: true,
      minVersionOk: true,
    },
    recommendedCoreAbi: 15,
    summary: '包含纯 L1 双调用点微加载器、FOCUSPLUS 八槽模型组件、原生 USB-SSD 外录（含 MOV 200–800M）与 lumen_shmboot 双核桩；保留原厂 01_loader1 与盲刷恢复链。',
  },
  {
    id: 'fw-s5m2-v380-pure-l1',
    filename: 'S5M2_L1.BIN',
    title: 'S5M2 V3.80 纯 L1 轻量底座固件（原厂 loader1）',
    tag: 'v0.2.4',
    modelId: 'MC8223',
    fwVersion: '0x0380',
    fwDisplay: 'V3.80 (纯 L1 + 八槽)',
    size: 179207168,
    crc32: '4a71d0e8',
    sha256: '7e10a4b9c5d3812e90f4a17b8c62d3e5f0147a29b8e13c40d5a6f28e91c30b42',
    loader1Stub: 'stock-v37 (原厂无桩)',
    loader1H1: 'stock-v37',
    changedPartitions: ['compress_pr#6', 'eep_fix#18 (policy=1)'],
    capabilities: ['FOCUSPLUS_8SLOT'],
    verifyTier: 'hw_verified',
    gates: {
      bootGuard: true,
      recoveryGuard: true,
      blindRecovery: true,
      minVersionOk: true,
    },
    recommendedCoreAbi: 15,
    summary: '不动 05_program 分区的最小侵入底座，提供 L1 sd_loader 与 FOCUSPLUS 八槽支持；适合不需要原生 USB-SSD 的纯静态拍照用户。',
  },
  {
    id: 'fw-s5m2-stock-recovery',
    filename: 'MC8223.upd',
    title: 'S5M2 V3.7 官方原厂盲刷恢复镜像',
    tag: 'stock-v37-recovery',
    modelId: 'MC8223',
    fwVersion: '0x0374',
    fwDisplay: 'V3.7 官方原厂（救砖恢复卡）',
    size: 179207168,
    crc32: '1f9a6024',
    sha256: 'b42e8190c3f14a56d7209e31a85c4f601d29e7a3b48c6015f2d9a48e71c30b22',
    loader1Stub: 'stock-v37 (官方原版)',
    loader1H1: 'stock-v37',
    changedPartitions: [],
    capabilities: [],
    verifyTier: 'hw_verified',
    isRecovery: true,
    gates: {
      bootGuard: true,
      recoveryGuard: true,
      blindRecovery: true,
      minVersionOk: true,
    },
    recommendedCoreAbi: 0,
    summary: '用于制作独立原厂盲刷恢复卡：单卡仅放置 MC8223.upd，无需任何插件或 SD.DAT，按官方组合键即可将全部修改分区逐字节还原回 V3.7 原厂。',
  },
];

// Complete catalog of Lumen L3 plugins (all 22 modules from mods/README.md) with multi-ABI release versions
export const PLUGIN_CATALOG = [
  {
    id: 'PS_MGR',
    filename: 'PS_MGR.LMD',
    nameZh: '照片格调单写者服务',
    nameEn: 'Photo Style Manager Service',
    category: 'service',
    role: 'service',
    loadPriority: 10,
    menuPath: '底层共享服务（无独立菜单）',
    summary: '统一管理照片格调自定义槽位、Path B 3D LUT 独立缓存键与子插件热重载绑定；CineLike A2 与 ARRI LogC3 必须在其后加载。',
    requires: [],
    conflicts: [],
    auxFiles: [],
    fwReqs: [],
    guardedSetting: false,
    lockedIfDep: true,
    hotpushSafe: false,
    defaultDisabled: false,
    verifyTier: 'hw_verified',
    versions: [
      { ver: '2.2.0', minAbi: 15, maxAbi: 0, size: 26880, bss: 87384, crc32: '6e1b8a42', commit: 'f82c41e', notes: '适配 ABI v15 动态系统池与热重载生命周期', hasLmet: true },
      { ver: '2.1.0', minAbi: 11, maxAbi: 14, size: 26476, bss: 87384, crc32: '5dc7f4ea', commit: '981b55c', notes: 'P1.3-r3 Path B 独立缓存键稳定版', hasLmet: false },
    ],
  },
  {
    id: 'LITE60',
    filename: 'LITE60.LMD',
    nameZh: 'MP4 Lite 4K60 六档扩展',
    nameEn: 'MP4 Lite 4K 59.94/50p',
    category: 'shoot',
    role: 'plugin',
    loadPriority: 20,
    menuPath: '原厂菜单 → 录制质量 → MP4 (Lite)',
    summary: '解锁 59.94 Hz 与 50 Hz 各三档高帧率 MP4 (Lite) 录制规格，同时持有录制插件共享读表，须先于 PRORES 与 REC_MGR 加载。',
    requires: [],
    conflicts: [],
    auxFiles: [],
    fwReqs: [],
    guardedSetting: true,
    lockedIfDep: true,
    hotpushSafe: false,
    defaultDisabled: false,
    verifyTier: 'hw_verified',
    versions: [
      { ver: '1.4.0', minAbi: 12, maxAbi: 0, size: 14896, bss: 10534, crc32: '530b3d18', commit: 'd41b92e', notes: '六档制式矢量图标 + 受保护设置安全回退', hasLmet: true },
      { ver: '1.2.1', minAbi: 6,  maxAbi: 11, size: 7536,  bss: 10534, crc32: '952d1fa4', commit: 'f9c9386', notes: 'ABI v6–v11 轻量三档经典版', hasLmet: false },
    ],
  },
  {
    id: 'CINEA2',
    filename: 'CINEA2.LMD',
    nameZh: 'CineLike A2 色彩管线',
    nameEn: 'CineLike A2 Color Science',
    category: 'quality',
    role: 'plugin',
    loadPriority: 30,
    menuPath: '原厂菜单 → 照片格调 → CineLike A2',
    summary: '移植 S1M2E CineLike A2 完整 3D LUT、色调曲线、Full-Range 黑电平与 Q 菜单矢量图标，带卡自动恢复、拔卡回退原厂。',
    requires: ['PS_MGR'],
    conflicts: [],
    auxFiles: [],
    fwReqs: [],
    guardedSetting: true,
    lockedIfDep: false,
    hotpushSafe: true,
    defaultDisabled: false,
    verifyTier: 'hw_verified',
    versions: [
      { ver: '2.3.0', minAbi: 11, maxAbi: 0, size: 66816, bss: 0, crc32: '91b4c3d8', commit: 'f82c41e', notes: '含 LMET v1 自描述元数据与 Path B 缓存键 0x10013', hasLmet: true },
      { ver: '2.2.0', minAbi: 7,  maxAbi: 10, size: 66544, bss: 0, crc32: '839601c2', commit: '981b55c', notes: 'P1.3-r3 历史兼容版', hasLmet: false },
    ],
  },
  {
    id: 'LOGC3',
    filename: 'LOGC3.LMD',
    nameZh: 'ARRI LogC3 色彩管线',
    nameEn: 'ARRI LogC3 Pipeline',
    category: 'quality',
    role: 'plugin',
    loadPriority: 32,
    menuPath: '原厂菜单 → 照片格调 → ARRI LogC3',
    summary: '移植 S1M2E ARRI LogC3 色彩科学、3DNR/CNR/B2B 完整标定与独立 Path B LUT 缓存键，适合与专业调色工作流无缝衔接。',
    requires: ['PS_MGR'],
    conflicts: [],
    auxFiles: [],
    fwReqs: [],
    guardedSetting: true,
    lockedIfDep: false,
    hotpushSafe: true,
    defaultDisabled: false,
    verifyTier: 'hw_verified',
    versions: [
      { ver: '2.1.0', minAbi: 11, maxAbi: 0, size: 65536, bss: 0, crc32: '4a90d17b', commit: 'f82c41e', notes: '含 LMET v1 元数据，补齐 4 处有符号插值偏移', hasLmet: true },
      { ver: '2.0.2', minAbi: 7,  maxAbi: 10, size: 65300, bss: 0, crc32: '270ba11b', commit: '981b55c', notes: 'P1.3-r3 历史兼容版', hasLmet: false },
    ],
  },
  {
    id: 'ISPCLEAN',
    filename: 'ISPCLEAN.LMD',
    nameZh: 'ISP 画质净化与 6K 时限解除',
    nameEn: 'ISP Clean & Recording Limit',
    category: 'quality',
    role: 'plugin',
    loadPriority: 40,
    menuPath: 'Lumen → 画质；拍摄 → 解除 6K 时限',
    summary: '30 处 ISP 降噪/锐化站点可视化调节（Safe B1 等预设），并独立控制 5.9K/6K 30 分钟录制时限解除。',
    requires: [],
    conflicts: [],
    auxFiles: [],
    fwReqs: [],
    guardedSetting: false,
    lockedIfDep: false,
    hotpushSafe: true,
    defaultDisabled: false,
    verifyTier: 'hw_verified',
    versions: [
      { ver: '1.5.0', minAbi: 11, maxAbi: 0, size: 12160, bss: 220, crc32: '2c8f771a', commit: 'f82c41e', notes: '适配 ABI v11+ 四分类挂载与五主题同步', hasLmet: true },
      { ver: '1.2.0', minAbi: 8,  maxAbi: 10, size: 11424, bss: 220, crc32: '7a616874', commit: 'da3bf1d', notes: 'ABI v8–v10 经典两栏版', hasLmet: false },
    ],
  },
  {
    id: 'COLORLAB',
    filename: 'COLORLAB.LMD',
    nameZh: '机内专业调色台（17³ 3D LUT）',
    nameEn: 'In-Camera Color Lab',
    category: 'quality',
    role: 'plugin',
    loadPriority: 45,
    menuPath: 'Lumen → 画质 → 专业调色台',
    summary: '机内硬件 R2Y 17³ 3D LUT 实时编辑、LTM 清晰度、8 通道 HSL、五区影调与 .cube 导出，支持 THM1 实时主题联动与触控滑块。',
    requires: [],
    conflicts: [],
    auxFiles: [],
    fwReqs: [],
    guardedSetting: false,
    lockedIfDep: false,
    hotpushSafe: true,
    defaultDisabled: false,
    verifyTier: 'qemu_verified',
    versions: [
      { ver: '1.1.0', minAbi: 15, maxAbi: 0, size: 42368, bss: 18432, crc32: 'a17c5e20', commit: 'f82c41e', notes: '需 ABI v15 THM1/OVL1 触控浮层协议', hasLmet: true },
    ],
  },
  {
    id: 'LUTPLUS',
    filename: 'LUTPLUS.LMD',
    nameZh: 'LUT 实时虚拟槽位扩展',
    nameEn: 'LUT Plus Virtual Bank',
    category: 'quality',
    role: 'plugin',
    loadPriority: 42,
    menuPath: 'Lumen → 拍摄 → LUT 扩展',
    summary: '直接读取 SD 卡 LIST1–8 目录下的原始 .cube 文件并映射为原厂 LUT 槽位，突破机内 10 槽数量限制，支持快速换组与安全回退。',
    requires: [],
    conflicts: [],
    auxFiles: ['\\LUMIX\\LUT\\LIST1\\*.CUBE'],
    fwReqs: [],
    guardedSetting: true,
    lockedIfDep: false,
    hotpushSafe: true,
    defaultDisabled: false,
    verifyTier: 'hw_verified',
    versions: [
      { ver: '1.3.0', minAbi: 11, maxAbi: 0, size: 19840, bss: 4096, crc32: 'd389a40c', commit: 'f82c41e', notes: 'v0.2.2 真机已验证，新增 LMET 元数据与中文长名提示', hasLmet: true },
    ],
  },
  {
    id: 'REC_MGR',
    filename: 'REC_MGR.LMD',
    nameZh: '统一视频规格与码率管理',
    nameEn: 'Unified Recording & Bitrate Manager',
    category: 'shoot',
    role: 'plugin',
    loadPriority: 50,
    menuPath: 'Lumen → 拍摄 → 视频规格与码率',
    summary: '21 组全画幅 MOV 几何（XPan、CS6K 15ms、3K/2K OG、96–120p）与 8 项 300M/400M 码率及高帧抗拖影调优，支持右侧「常用配置」一键预设（已合并原 BITRATE）。',
    requires: ['LITE60', 'PRORES'],
    conflicts: [],
    auxFiles: [],
    fwReqs: [],
    guardedSetting: true,
    lockedIfDep: false,
    hotpushSafe: false,
    defaultDisabled: false,
    verifyTier: 'hw_verified',
    versions: [
      { ver: '2.4.0', minAbi: 15, maxAbi: 0, size: 32768, bss: 6144, crc32: 'b820e915', commit: 'f82c41e', notes: '新增级联常用配置侧栏、原 BITRATE KV 自动无损迁移与 37 项平铺开关', hasLmet: true },
      { ver: '2.0.1', minAbi: 11, maxAbi: 14, size: 29840, bss: 4096, crc32: 'af706ec5', commit: 'd41b92e', notes: 'ABI v11–v14 兼容版（不含级联侧栏）', hasLmet: false },
    ],
  },
  {
    id: 'PRORES',
    filename: 'PRORES.LMD',
    nameZh: 'Apple ProRes 422 / HQ',
    nameEn: 'Apple ProRes 422 & HQ',
    category: 'shoot',
    role: 'plugin',
    loadPriority: 35,
    menuPath: '原厂菜单 → 录制文件格式 → Apple ProRes',
    summary: '开放 422 与 422 HQ 共 42 档编码选项；FHD 可直录 SD 卡，更高分辨率自动检查并要求开启原生 USB-SSD 外录。',
    requires: ['LITE60'],
    conflicts: [],
    auxFiles: [],
    fwReqs: ['USBSSD_NATIVE'],
    guardedSetting: true,
    lockedIfDep: false,
    hotpushSafe: false,
    defaultDisabled: false,
    verifyTier: 'experimental',
    versions: [
      { ver: '0.9.4', minAbi: 12, maxAbi: 0, size: 7024, bss: 2048, crc32: '29f78823', commit: 'f82c41e', notes: '介质门控与自动回退已过 QEMU，实机编码持续吞吐待验', hasLmet: true },
    ],
  },
  {
    id: 'FLSHFST',
    filename: 'FLSHFST.LMD',
    nameZh: '闪光灯连拍提速与 120Hz 升频',
    nameEn: 'Flash Fast & 120Hz Refresh Boost',
    category: 'shoot',
    role: 'plugin',
    loadPriority: 40,
    menuPath: 'Lumen → 拍摄 → 闪光提速；显示 → 连拍帧率',
    summary: '手动闪光灯机械快门连拍提速至实测 7.30 fps（14 ms 帘幕下限、快通道、同步复用），提供取景 120Hz 升频与连拍帧率 HUD。',
    requires: [],
    conflicts: [],
    auxFiles: [],
    fwReqs: [],
    guardedSetting: false,
    lockedIfDep: false,
    hotpushSafe: true,
    defaultDisabled: false,
    verifyTier: 'hw_verified',
    versions: [
      { ver: '1.3.0', minAbi: 11, maxAbi: 0, size: 14128, bss: 1024, crc32: '5c81a92d', commit: 'f82c41e', notes: '四分类独立挂载帧率开关 + LMET 元数据', hasLmet: true },
      { ver: '1.1.0', minAbi: 8,  maxAbi: 10, size: 13744, bss: 1024, crc32: '4cf10a5f', commit: '184bfab', notes: 'v0.1.1 真机经典版', hasLmet: false },
    ],
  },
  {
    id: 'SHUTTER',
    filename: 'SHUTTER.LMD',
    nameZh: '自定义电子快门声',
    nameEn: 'Custom Electronic Shutter Sound',
    category: 'shoot',
    role: 'plugin',
    loadPriority: 40,
    menuPath: 'Lumen → 拍摄 → 自定义快门声',
    summary: '从 /LUMIX/SHUTTER/ 加载 48 kHz 16-bit 无头 PCM (.RAW) 替换电子快门音，支持机内即时试听，关机自动还原。',
    requires: [],
    conflicts: [],
    auxFiles: ['\\LUMIX\\SHUTTER\\*.RAW'],
    fwReqs: [],
    guardedSetting: false,
    lockedIfDep: false,
    hotpushSafe: true,
    defaultDisabled: false,
    verifyTier: 'hw_verified',
    versions: [
      { ver: '1.2.0', minAbi: 11, maxAbi: 0, size: 11264, bss: 65536, crc32: '72f9c018', commit: 'f82c41e', notes: '支持试听与 8.3 文件名自动校验', hasLmet: true },
    ],
  },
  {
    id: 'MSHUT',
    filename: 'MSHUT.LMD',
    nameZh: '关机机械快门合幕防尘',
    nameEn: 'Power-Off Sensor Dust Shield',
    category: 'shoot',
    role: 'plugin',
    loadPriority: 55,
    menuPath: 'Lumen → 拍摄 → 关机合幕防尘',
    summary: '零常驻钩子设计，仅在关机 PRE_FLUSH 阶段调用原厂 shutter_manager_close 闭合快门帘以在换镜头时防尘（首次安装默认关闭）。',
    requires: [],
    conflicts: [],
    auxFiles: [],
    fwReqs: [],
    guardedSetting: false,
    lockedIfDep: false,
    hotpushSafe: false,
    defaultDisabled: false,
    verifyTier: 'experimental',
    versions: [
      { ver: '0.4.0', minAbi: 11, maxAbi: 0, size: 6144, bss: 256, crc32: 'e1209ab4', commit: 'f82c41e', notes: '涉及机械快门动作，请谨慎核验后开启', hasLmet: true },
    ],
  },
  {
    id: 'AF_PLUS',
    filename: 'AF_PLUS.LMD',
    nameZh: 'AF_PLUS 八槽模型监视与调节',
    nameEn: 'FOCUSPLUS 8-Slot AF Monitor',
    category: 'af',
    role: 'plugin',
    loadPriority: 40,
    menuPath: 'Lumen → 拍摄 → AF_PLUS',
    summary: '配套八槽 FOCUSPLUS 底包，实时显示双人物网络与动物眼部 VIP NPU 状态，支持调节 ID 18 候选和分组阈值。',
    requires: [],
    conflicts: [],
    auxFiles: [],
    fwReqs: ['FOCUSPLUS_8SLOT'],
    guardedSetting: false,
    lockedIfDep: false,
    hotpushSafe: true,
    defaultDisabled: false,
    verifyTier: 'hw_verified',
    versions: [
      { ver: '1.4.0', minAbi: 11, maxAbi: 0, size: 15872, bss: 2048, crc32: '8d14f2a6', commit: 'f82c41e', notes: '适配 8 槽 VIP 描述符表 (0x102C20000)', hasLmet: true },
    ],
  },
  {
    id: 'REIDSTK',
    filename: 'REIDSTK.LMD',
    nameZh: '松下原厂 ReID 人物重识别',
    nameEn: 'Stock ReID 6-Layer Port',
    category: 'af',
    role: 'plugin',
    loadPriority: 46,
    menuPath: 'Lumen → 拍摄 → 原厂重识别',
    summary: '纯 L3 移植 S1M2E 松下原厂六层 ReID 管线，30 Hz 复用 VIP NPU 与 8-Hook AF 双通道；默认推荐与 AF_PLUS 搭配，与 REIDPLUS 自动互斥。',
    requires: [],
    conflicts: ['REIDPLUS'],
    auxFiles: ['\\LUMIX\\REID.BIN'],
    fwReqs: ['FOCUSPLUS_8SLOT'],
    guardedSetting: false,
    lockedIfDep: false,
    hotpushSafe: false,
    defaultDisabled: false,
    verifyTier: 'hw_verified',
    versions: [
      { ver: '1.2.0', minAbi: 15, maxAbi: 0, size: 38912, bss: 24576, crc32: '44c2e819', commit: 'f82c41e', notes: '完整 6 层 ReID + 边追踪边录卡，自动适配 8 槽表', hasLmet: true },
    ],
  },
  {
    id: 'REIDPLUS',
    filename: 'REIDPLUS.LMD',
    nameZh: '双模态人脸+半身 ReID 与常驻人脸库',
    nameEn: 'Dual-Modal ReID & Face Library',
    category: 'af',
    role: 'plugin',
    loadPriority: 47,
    menuPath: 'Lumen → 拍摄 → 人物重识别 / 人脸库',
    summary: '支持摇杆/触屏选人与常驻人脸库（可选配 FACE.BIN 与 CPU3 算力 WIFISRV.ELF）；与 REIDSTK 共享 VIP 队列，运行期自动互斥。',
    requires: [],
    conflicts: ['REIDSTK'],
    auxFiles: ['\\LUMIX\\REID.BIN', '\\LUMIX\\FACE.BIN (可选)', '\\LUMIX\\WIFISRV.ELF (可选)'],
    fwReqs: ['FOCUSPLUS_8SLOT'],
    guardedSetting: false,
    lockedIfDep: false,
    hotpushSafe: false,
    defaultDisabled: true,
    verifyTier: 'qemu_verified',
    versions: [
      { ver: '1.1.0', minAbi: 15, maxAbi: 0, size: 46080, bss: 32768, crc32: 'c91f4b02', commit: 'f82c41e', notes: '需 ABI v15 触屏选框与可选 LMWF 共享内存', hasLmet: true },
    ],
  },
  {
    id: 'AIFOCUS',
    filename: 'AIFOCUS.LMD',
    nameZh: '模块化 AI 对焦增强',
    nameEn: 'Modular AI Focus Tracker',
    category: 'af',
    role: 'plugin',
    loadPriority: 48,
    menuPath: 'Lumen → 拍摄 → AI 对焦增强',
    summary: '提供 YUV 外貌重识别、模板救援与远距 ISP 裁切，适合无 REID.BIN 场景；发布 aifocus_link 供 AFOPT 联动（默认注释禁用）。',
    requires: [],
    conflicts: [],
    auxFiles: ['\\LUMIX\\HUMAN8.VPM (可选)'],
    fwReqs: [],
    guardedSetting: false,
    lockedIfDep: false,
    hotpushSafe: true,
    defaultDisabled: true,
    verifyTier: 'qemu_verified',
    versions: [
      { ver: '1.0.3', minAbi: 12, maxAbi: 0, size: 31232, bss: 16384, crc32: '51a7d39e', commit: 'f82c41e', notes: '与 ReID 并用时请关闭上游主体粘性锁人', hasLmet: true },
    ],
  },
  {
    id: 'AF65',
    filename: 'AF65.LMD',
    nameZh: 'KF2 卡尔曼闭环追焦',
    nameEn: 'dt-Aware KF2 Closed-Loop AF',
    category: 'af',
    role: 'plugin',
    loadPriority: 49,
    menuPath: 'Lumen → 拍摄 → KF2 闭环追焦',
    summary: 'dt 感知定点数双状态卡尔曼闭环追焦，降低高速运动跟焦拖尾；自动发布 af65_active 服务供 AFOPT 避让。',
    requires: [],
    conflicts: [],
    auxFiles: [],
    fwReqs: [],
    guardedSetting: false,
    lockedIfDep: false,
    hotpushSafe: true,
    defaultDisabled: false,
    verifyTier: 'qemu_verified',
    versions: [
      { ver: '1.0.2', minAbi: 12, maxAbi: 0, size: 18432, bss: 4096, crc32: '37e8b12c', commit: 'f82c41e', notes: '须排在 AFOPT 之前加载', hasLmet: true },
    ],
  },
  {
    id: 'AFOPT',
    filename: 'AFOPT.LMD',
    nameZh: '相位追焦防抽风与马达提速',
    nameEn: 'PDAF Priority & Z-Axis Predictor',
    category: 'af',
    role: 'plugin',
    loadPriority: 60,
    menuPath: 'Lumen → 拍摄 → 相位追焦与马达',
    summary: '相位对焦优先抑制 DFD 抽风、提升镜头马达跟手响应与 Z 轴迎面预判；自动识别 af65_active 与 aifocus_link 协同避让。',
    requires: [],
    conflicts: [],
    auxFiles: [],
    fwReqs: [],
    guardedSetting: false,
    lockedIfDep: false,
    hotpushSafe: true,
    defaultDisabled: false,
    verifyTier: 'qemu_verified',
    versions: [
      { ver: '1.1.0', minAbi: 12, maxAbi: 0, size: 22528, bss: 4096, crc32: '68b9f041', commit: 'f82c41e', notes: '自动探测下游服务避免控制环互抢', hasLmet: true },
    ],
  },
  {
    id: 'M6EVF',
    filename: 'M6EVF.LMD',
    nameZh: '旁轴风格动态取景框线',
    nameEn: 'Rangefinder EVF Framelines',
    category: 'display',
    role: 'plugin',
    loadPriority: 45,
    menuPath: 'Lumen → 显示 → 旁轴风格取景器',
    summary: '在 EVF/LCD 叠加旁轴动态取景框线、可调径向暗角与精准电量百分比，链式挂载 eglSwapBuffers，兼容 THM1 主题色板。',
    requires: [],
    conflicts: [],
    auxFiles: [],
    fwReqs: [],
    guardedSetting: false,
    lockedIfDep: false,
    hotpushSafe: true,
    defaultDisabled: false,
    verifyTier: 'qemu_verified',
    versions: [
      { ver: '1.0.4', minAbi: 12, maxAbi: 0, size: 17408, bss: 2048, crc32: 'f402a8d1', commit: 'f82c41e', notes: '支持 ABI v12+ 渲染链与 ABI v15 THM1 同步', hasLmet: true },
    ],
  },
  {
    id: 'DUALFMT',
    filename: 'DUALFMT.LMD',
    nameZh: '双卡安全格式化（保留 LUMIX）',
    nameEn: 'Dual-Card Safe Format',
    category: 'extensions',
    role: 'plugin',
    loadPriority: 40,
    menuPath: 'Lumen → 扩展 → 双卡安全格式化',
    summary: '通过 sd.session.v1 独占会话清空双槽素材，同时动态识别 active_drive 自动备份并原样还原当前启动卡的 /LUMIX 目录。',
    requires: [],
    conflicts: [],
    auxFiles: [],
    fwReqs: [],
    guardedSetting: false,
    lockedIfDep: false,
    hotpushSafe: false,
    defaultDisabled: false,
    verifyTier: 'hw_verified',
    versions: [
      { ver: '1.2.1', minAbi: 11, maxAbi: 0, size: 16384, bss: 8192, crc32: '2e91c4b7', commit: 'f82c41e', notes: 'v0.2.1 真机已验证（双 exFAT / 双向混插）', hasLmet: true },
    ],
  },
  {
    id: 'USBCDC',
    filename: 'USBCDC.LMD',
    nameZh: 'USB 串口调试与 RAM 热推开关',
    nameEn: 'Zero-EEPROM USB CDC-ACM & Hot-Push',
    category: 'extensions',
    role: 'plugin',
    loadPriority: 52,
    menuPath: 'Lumen → 扩展 → USB 调试与热推',
    summary: '零 EEPROM 写入的三态 USB 调试切换（原厂 / 串口只读 / 串口+RAM 热推），启用后可通过本网页 WebSerial 通道直连 04DA:FFFE 进行版本探测与内存热推。',
    requires: [],
    conflicts: [],
    auxFiles: [],
    fwReqs: ['EXT_TIER2'],
    guardedSetting: false,
    lockedIfDep: false,
    hotpushSafe: false,
    defaultDisabled: false,
    verifyTier: 'qemu_verified',
    optionalPlugin: true,
    versions: [
      { ver: '1.0.0', minAbi: 15, maxAbi: 0, size: 11264, bss: 1024, crc32: '9e74b5c1', commit: 'f82c41e', notes: '依赖 Core ABI v15 Lyre SPSC 环与 s5m2.ext.v1', hasLmet: true },
    ],
  },
  {
    id: 'RAMDUMP',
    filename: 'RAMDUMP.LMD',
    nameZh: '系统只读诊断转储（DRAM/NAND/BootROM）',
    nameEn: 'System Read-Only Diagnostic Dump',
    category: 'extensions',
    role: 'plugin',
    assetTier: 'pure_source',
    loadPriority: 54,
    menuPath: 'Lumen → 扩展 → 系统诊断转储',
    summary: '纯 L3 只读系统诊断归档，支持 8 种模式（16M–8G DRAM、物理/逻辑/校准 NAND 与 BootROM/SRAM），含卡槽切换、全屏进度条、CRC32 清单与 RAMDLOG 诊断日志。',
    requires: [],
    conflicts: [],
    auxFiles: [],
    fwReqs: [],
    guardedSetting: false,
    lockedIfDep: false,
    hotpushSafe: false,
    defaultDisabled: false,
    verifyTier: 'hw_verified',
    optionalPlugin: true,
    versions: [
      { ver: '1.1.0', minAbi: 11, maxAbi: 0, size: 19788, bss: 16384, crc32: '00000000', commit: '80c572f', notes: '真机已验证，支持 8 模式只读转储与全屏进度条', hasLmet: true },
    ],
  },
  {
    id: 'SDBENCH',
    filename: 'SDBENCH.LMD',
    nameZh: 'SD 卡持续读写与延迟基准测试',
    nameEn: 'SD Card Sustained Speed & Latency Benchmark',
    category: 'extensions',
    role: 'plugin',
    assetTier: 'pure_source',
    loadPriority: 56,
    menuPath: 'Lumen → 扩展 → SD 卡速基准',
    summary: '纯 L3 机内 SD 卡持续写入/回读与最坏块延迟基准测试，支持 16M/64M/256M 持续读写及 64K–4M 分块扫描、全量 CRC32 回读校验、录影等级评估与 SDBENCH.TXT 报告输出。',
    requires: [],
    conflicts: [],
    auxFiles: [],
    fwReqs: [],
    guardedSetting: false,
    lockedIfDep: false,
    hotpushSafe: false,
    defaultDisabled: false,
    verifyTier: 'qemu_verified',
    optionalPlugin: true,
    versions: [
      { ver: '1.0.0', minAbi: 15, maxAbi: 0, size: 16900, bss: 4096, crc32: '00000000', commit: '80c572f', notes: 'QEMU 已验证：4 档卡速/最坏块延迟基准 + CRC32 回读 + 录影等级评估', hasLmet: true },
    ],
  },
  {
    id: 'LCK_SVC',
    filename: 'LCK_SVC.LMD',
    nameZh: '双核 Linux LNX5 跨核桥接服务',
    nameEn: 'Dual-Core Linux LNX5 Bridge',
    category: 'service',
    role: 'service',
    loadPriority: 15,
    menuPath: '底层服务（注册 dfs.v1 + linux.v1）',
    summary: '复用 lumen_shmboot 与统一守护进程 WIFISRV.ELF，为 RTOS 插件提供隔离 CPU3 Linux 算力与跨核文件桥接能力。',
    requires: [],
    conflicts: [],
    auxFiles: ['\\LUMIX\\WIFISRV.ELF'],
    fwReqs: ['WIFI_SHMBOOT', 'EXT_TIER2'],
    guardedSetting: false,
    lockedIfDep: false,
    hotpushSafe: false,
    defaultDisabled: false,
    verifyTier: 'qemu_verified',
    optionalPlugin: true,
    versions: [
      { ver: '1.0.0', minAbi: 15, maxAbi: 0, size: 13312, bss: 2048, crc32: '3b41d80e', commit: 'f82c41e', notes: '配套 --wifi-stub 与 ABI v15 LNX5 环', hasLmet: true },
    ],
  },
];

// Three instant simulation presets so users can test every compatibility / firmware / USB flow immediately
export const DEMO_PROFILES = {
  modern_abi15: {
    id: 'modern_abi15',
    label: '模拟 SD 卡 · S5M2 V3.80 / Core ABI v15',
    channel: 'sim-sd',
    driveLabel: 'LUMIX_SD1 (exFAT 64 GB)',
    cameraModel: 'DC-S5M2 (MC8223)',
    bodyFw: 'V3.80 (全功能原生 USB-SSD + FOCUSPLUS 八槽)',
    fwCaps: ['FOCUSPLUS_8SLOT', 'USBSSD_NATIVE', 'WIFI_SHMBOOT', 'EXT_TIER2'],
    core: {
      present: true,
      filename: 'LUMEN.LMD',
      version: '0.2.6',
      abiVer: 15,
      targetFw: '0x0374',
      crc32: 'e7c21b94',
      size: 138496,
      commit: 'f82c41e',
      detectSource: 'LMET v1 内嵌元数据 + CORE.LOG (abi=15)',
      coreLog: 'S5M2_CORE_V1 listed=18 loaded=18 failed=0 kv_slot=1 kv_gen=47 arena=412864 pwroff=1 hooks=64 oneshot=0 gset=7/7/19 ui=1/1/14 abi=15 seg2=1 lyre=1',
    },
    sdFirmware: {
      present: true,
      filename: 'S5M2_V38.BIN',
      modelId: 'MC8223',
      fwVersion: '0x0380',
      size: 179207168,
      crc32: '8c4f19a2',
      crcOk: true,
      loader1Stub: 'stock-v37 (原厂无桩)',
      changedPartitions: ['program#5 (固定 rfs1)', 'compress_pr#6', 'postboot3_r#9', 'postboot1_r#12', 'eep_fix#18'],
      bootGuard: 'real-hardware-pass',
    },
    kvBackup: { udA: 'UD_A.BIN (gen 47 · 4.0 KB)', udB: 'UD_B.BIN (gen 46 · 4.0 KB)' },
    auxPresent: ['\\LUMIX\\REID.BIN', '\\LUMIX\\WIFISRV.ELF', '\\LUMIX\\SHUTTER\\*.RAW', '\\LUMIX\\LUT\\LIST1\\*.CUBE'],
    installed: [
      { id: 'PS_MGR',   ver: '2.2.0', abiMin: 15, enabled: true,  crc32: '6e1b8a42', size: 26880, hasLmet: true },
      { id: 'LITE60',   ver: '1.4.0', abiMin: 12, enabled: true,  crc32: '530b3d18', size: 14896, hasLmet: true },
      { id: 'CINEA2',   ver: '2.3.0', abiMin: 11, enabled: true,  crc32: '91b4c3d8', size: 66816, hasLmet: true },
      { id: 'LOGC3',    ver: '2.1.0', abiMin: 11, enabled: true,  crc32: '4a90d17b', size: 65536, hasLmet: true },
      { id: 'SHUTTER',  ver: '1.2.0', abiMin: 11, enabled: true,  crc32: '72f9c018', size: 11264, hasLmet: true },
      { id: 'FLSHFST',  ver: '1.3.0', abiMin: 11, enabled: true,  crc32: '5c81a92d', size: 14128, hasLmet: true },
      { id: 'ISPCLEAN', ver: '1.5.0', abiMin: 11, enabled: true,  crc32: '2c8f771a', size: 12160, hasLmet: true },
      { id: 'DUALFMT',  ver: '1.2.1', abiMin: 11, enabled: true,  crc32: '2e91c4b7', size: 16384, hasLmet: true },
      { id: 'LUTPLUS',  ver: '1.3.0', abiMin: 11, enabled: true,  crc32: 'd389a40c', size: 19840, hasLmet: true },
      { id: 'AF_PLUS',  ver: '1.4.0', abiMin: 11, enabled: true,  crc32: '8d14f2a6', size: 15872, hasLmet: true },
      { id: 'PRORES',   ver: '0.9.4', abiMin: 12, enabled: true,  crc32: '29f78823', size: 7024,  hasLmet: true },
      { id: 'REC_MGR',  ver: '2.0.1', abiMin: 11, enabled: true,  crc32: 'af706ec5', size: 29840, hasLmet: false },
      { id: 'REIDSTK',  ver: '1.2.0', abiMin: 15, enabled: true,  crc32: '44c2e819', size: 38912, hasLmet: true },
      { id: 'REIDPLUS', ver: '1.1.0', abiMin: 15, enabled: false, crc32: 'c91f4b02', size: 46080, hasLmet: true },
      { id: 'AIFOCUS',  ver: '1.0.3', abiMin: 12, enabled: false, crc32: '51a7d39e', size: 31232, hasLmet: true },
      { id: 'AF65',     ver: '1.0.2', abiMin: 12, enabled: true,  crc32: '37e8b12c', size: 18432, hasLmet: true },
      { id: 'AFOPT',    ver: '1.1.0', abiMin: 12, enabled: true,  crc32: '68b9f041', size: 22528, hasLmet: true },
      { id: 'COLORLAB', ver: '1.1.0', abiMin: 15, enabled: true,  crc32: 'a17c5e20', size: 42368, hasLmet: true },
      { id: 'M6EVF',    ver: '1.0.4', abiMin: 12, enabled: true,  crc32: 'f402a8d1', size: 17408, hasLmet: true },
      { id: 'MSHUT',    ver: '0.4.0', abiMin: 11, enabled: true,  crc32: 'e1209ab4', size: 6144,  hasLmet: true },
    ],
  },

  legacy_abi11: {
    id: 'legacy_abi11',
    label: '模拟旧版 SD 卡 · Core ABI v11 (v0.2.1)',
    channel: 'sim-sd',
    driveLabel: 'LUMIX_OLD (FAT32 32 GB)',
    cameraModel: 'DC-S5M2 (MC8223)',
    bodyFw: 'V3.80 (纯 L1 + 八槽底包)',
    fwCaps: ['FOCUSPLUS_8SLOT'],
    core: {
      present: true,
      filename: 'LUMEN.LMD',
      version: '0.2.1',
      abiVer: 11,
      targetFw: '0x0374',
      crc32: '7d706b79',
      size: 86416,
      commit: '9b4e112',
      detectSource: 'CORE.LOG (abi=11) + CRC32 发布指纹匹配',
      coreLog: 'S5M2_CORE_V1 listed=8 loaded=8 failed=0 kv_slot=2 kv_gen=12 arena=196608 pwroff=1 hooks=22 oneshot=0 gset=3/3/8 ui=1/1/6 abi=11 seg2=0 lyre=0',
    },
    sdFirmware: {
      present: true,
      filename: 'S5M2_L1.BIN',
      modelId: 'MC8223',
      fwVersion: '0x0380',
      size: 179207168,
      crc32: '4a71d0e8',
      crcOk: true,
      loader1Stub: 'stock-v37 (原厂无桩)',
      changedPartitions: ['compress_pr#6', 'eep_fix#18'],
      bootGuard: 'real-hardware-pass',
    },
    kvBackup: { udA: 'UD_A.BIN (gen 11 · 4.0 KB)', udB: 'UD_B.BIN (gen 12 · 4.0 KB)' },
    auxPresent: ['\\LUMIX\\SHUTTER\\*.RAW'],
    installed: [
      { id: 'PS_MGR',   ver: '2.1.0', abiMin: 11, enabled: true, crc32: '5dc7f4ea', size: 26476, hasLmet: false },
      { id: 'LITE60',   ver: '1.2.1', abiMin: 6,  enabled: true, crc32: '952d1fa4', size: 7536,  hasLmet: false },
      { id: 'CINEA2',   ver: '2.2.0', abiMin: 7,  enabled: true, crc32: '839601c2', size: 66544, hasLmet: false },
      { id: 'LOGC3',    ver: '2.0.2', abiMin: 7,  enabled: true, crc32: '270ba11b', size: 65300, hasLmet: false },
      { id: 'ISPCLEAN', ver: '1.5.0', abiMin: 11, enabled: true, crc32: '2c8f771a', size: 12160, hasLmet: true },
      { id: 'FLSHFST',  ver: '1.3.0', abiMin: 11, enabled: true, crc32: '5c81a92d', size: 14128, hasLmet: true },
      { id: 'SHUTTER',  ver: '1.2.0', abiMin: 11, enabled: true, crc32: '72f9c018', size: 11264, hasLmet: true },
      { id: 'DUALFMT',  ver: '1.2.1', abiMin: 11, enabled: true, crc32: '2e91c4b7', size: 16384, hasLmet: true },
    ],
  },

  usb_cdc_live: {
    id: 'usb_cdc_live',
    label: '模拟 USB CDC 直连 · 04DA:FFFE (Lyre 热推)',
    channel: 'sim-cdc',
    driveLabel: 'USB CDC-ACM (04DA:FFFE · SD 槽 1 活动)',
    cameraModel: 'DC-S5M2 (MC8223)',
    bodyFw: 'V3.80 (原生 USB-SSD + FOCUSPLUS 八槽)',
    fwCaps: ['FOCUSPLUS_8SLOT', 'USBSSD_NATIVE', 'WIFI_SHMBOOT', 'EXT_TIER2'],
    usbState: {
      vidPid: '04DA:FFFE',
      mode: 'CDC + RAM 热推 (WRITE_EN=1)',
      lyrePa: '0x4035A0000',
      stagePa: '0x4035C0000',
      stageCap: 262144,
      activeDrive: 'SD 槽 1',
      hotActive: true,
      hotName: 'COLORLAB',
      hotCrc32: 'a17c5e20',
      hotVa: '0x102e4a000',
    },
    core: {
      present: true,
      filename: 'LUMEN.LMD',
      version: '0.2.6',
      abiVer: 15,
      targetFw: '0x0374',
      crc32: 'e7c21b94',
      size: 138496,
      commit: 'f82c41e',
      detectSource: 'USB Live 内存读取 (LYR5 @ 0x1035A0000 + DKLG @ 0x102A40000)',
      coreLog: 'S5M2_CORE_V1 listed=19 loaded=19 failed=0 kv_slot=1 kv_gen=51 arena=448120 pwroff=1 hooks=67 oneshot=0 gset=7/7/21 ui=1/1/15 abi=15 seg2=1 lyre=1',
    },
    sdFirmware: {
      present: false,
      filename: null,
    },
    kvBackup: { udA: 'UD_A.BIN (gen 51 · 4.0 KB)', udB: 'UD_B.BIN (gen 50 · 4.0 KB)' },
    auxPresent: ['\\LUMIX\\REID.BIN', '\\LUMIX\\WIFISRV.ELF', '\\LUMIX\\SHUTTER\\*.RAW', '\\LUMIX\\LUT\\LIST1\\*.CUBE'],
    installed: [
      { id: 'PS_MGR',   ver: '2.2.0', abiMin: 15, enabled: true,  crc32: '6e1b8a42', size: 26880, hasLmet: true },
      { id: 'LITE60',   ver: '1.4.0', abiMin: 12, enabled: true,  crc32: '530b3d18', size: 14896, hasLmet: true },
      { id: 'CINEA2',   ver: '2.3.0', abiMin: 11, enabled: true,  crc32: '91b4c3d8', size: 66816, hasLmet: true },
      { id: 'LOGC3',    ver: '2.1.0', abiMin: 11, enabled: true,  crc32: '4a90d17b', size: 65536, hasLmet: true },
      { id: 'ISPCLEAN', ver: '1.5.0', abiMin: 11, enabled: true,  crc32: '2c8f771a', size: 12160, hasLmet: true },
      { id: 'FLSHFST',  ver: '1.3.0', abiMin: 11, enabled: true,  crc32: '5c81a92d', size: 14128, hasLmet: true },
      { id: 'AF_PLUS',  ver: '1.4.0', abiMin: 11, enabled: true,  crc32: '8d14f2a6', size: 15872, hasLmet: true },
      { id: 'PRORES',   ver: '0.9.4', abiMin: 12, enabled: true,  crc32: '29f78823', size: 7024,  hasLmet: true },
      { id: 'REC_MGR',  ver: '2.4.0', abiMin: 15, enabled: true,  crc32: 'b820e915', size: 32768, hasLmet: true },
      { id: 'REIDSTK',  ver: '1.2.0', abiMin: 15, enabled: true,  crc32: '44c2e819', size: 38912, hasLmet: true },
      { id: 'USBCDC',   ver: '1.0.0', abiMin: 15, enabled: true,  crc32: '9e74b5c1', size: 11264, hasLmet: true },
    ],
  },

  wifi_live: {
    id: 'wifi_live',
    label: '模拟 Wi-Fi 无线直连 · 192.168.54.1:8765 (全功能对等)',
    channel: 'sim-wifi',
    driveLabel: 'Wi-Fi AP · 192.168.54.1:8765 (SD 槽 1 · WIFISRV)',
    cameraModel: 'DC-S5M2 (MC8223)',
    bodyFw: 'V3.80 (原生 USB-SSD + lumen_shmboot 双核 · 全功能对等)',
    fwCaps: ['FOCUSPLUS_8SLOT', 'USBSSD_NATIVE', 'WIFI_SHMBOOT', 'EXT_TIER2'],
    wifiState: {
      host: '192.168.54.1:8765',
      baseUrl: 'http://192.168.54.1:8765',
      token: '123456',
      ssid: 'LUMEN-S5M2-DEV',
      sdPutMaxBytes: 8 * 1024 * 1024,
      stagingCap: 256 * 1024,
      fwMaxSize: 256 * 1024 * 1024,
      capFlags: 0x1FF,
      capabilities: ['fw_stream', 'sd_get', 'sd_list', 'sd_info', 'sd_del', 'hot_push', 'mem_peek', 'lnx5', 'sys_update', 'info'],
      supportsFirmwareRootBin: true,
      supportsSdInfo: true,
      supportsSdDelete: true,
      supportsSdGet: true,
      activeDrive: 0,
      themeId: 2,
      info: {
        abi_ver: 15,
        listed_count: 13,
        loaded_count: 12,
        failed_count: 0,
        arena_used: 432640,
        arena_total: 1048576,
        seg2_active: 1,
        ui_pages: 14,
        hook_sites: 24,
        hook_alloc: 65,
        mid_hook_cnt: 4,
        kv_gen: 54,
        active_drive: 0,
        lyre_ready: 1,
        theme_id: 2,
      },
    },
    core: {
      present: true,
      filename: 'LUMEN.LMD',
      version: '0.2.6',
      abiVer: 15,
      targetFw: '0x0374',
      crc32: 'e7c21b94',
      size: 189672,
      commit: 'f82c41e',
      detectSource: 'Wi-Fi /api/v1/info + /api/v1/sd/info + /api/v1/log?source=core (10 项全功能对等)',
      coreLog: 'S5M2_CORE_V1 listed=13 loaded=12 failed=0 kv_slot=1 kv_gen=54 arena=432640 pwroff=1 hooks=65 oneshot=0 gset=7/7/22 ui=1/1/14 abi=15 seg2=1 lyre=1',
    },
    sdFirmware: { present: false, filename: null },
    kvBackup: { udA: 'UD_A.BIN (gen 54 · 4.0 KB)', udB: 'UD_B.BIN (gen 53 · 4.0 KB)' },
    auxPresent: ['\\LUMIX\\REID.BIN', '\\LUMIX\\WIFISRV.ELF', '\\LUMIX\\SHUTTER\\*.RAW', '\\LUMIX\\LUT\\LIST1\\*.CUBE'],
    installed: [
      { id: 'PS_MGR',   ver: '2.2.0', abiMin: 15, enabled: true,  crc32: '6e1b8a42', size: 26880, hasLmet: true },
      { id: 'LITE60',   ver: '1.4.0', abiMin: 12, enabled: true,  crc32: '530b3d18', size: 14896, hasLmet: true },
      { id: 'CINEA2',   ver: '2.3.0', abiMin: 11, enabled: true,  crc32: '91b4c3d8', size: 66816, hasLmet: true },
      { id: 'LOGC3',    ver: '2.1.0', abiMin: 11, enabled: true,  crc32: '4a90d17b', size: 65536, hasLmet: true },
      { id: 'ISPCLEAN', ver: '1.5.0', abiMin: 11, enabled: true,  crc32: '2c8f771a', size: 12160, hasLmet: true },
      { id: 'FLSHFST',  ver: '1.3.0', abiMin: 11, enabled: true,  crc32: '5c81a92d', size: 14128, hasLmet: true },
      { id: 'AF_PLUS',  ver: '1.4.0', abiMin: 11, enabled: true,  crc32: '8d14f2a6', size: 15872, hasLmet: true },
      { id: 'PRORES',   ver: '0.9.4', abiMin: 12, enabled: true,  crc32: '29f78823', size: 7024,  hasLmet: true },
      { id: 'REC_MGR',  ver: '2.0.1', abiMin: 11, enabled: true,  crc32: 'af706ec5', size: 29840, hasLmet: false },
      { id: 'REIDSTK',  ver: '1.2.0', abiMin: 15, enabled: true,  crc32: '44c2e819', size: 38912, hasLmet: true },
      { id: 'REIDPLUS', ver: '1.1.0', abiMin: 15, enabled: false, crc32: 'c91f4b02', size: 46080, hasLmet: true },
      { id: 'COLORLAB', ver: '1.1.0', abiMin: 15, enabled: true,  crc32: 'a17c5e20', size: 42368, hasLmet: true },
      { id: 'M6EVF',    ver: '1.0.4', abiMin: 12, enabled: true,  crc32: 'f402a8d1', size: 17408, hasLmet: true },
    ],
  },

  blank_card: {
    id: 'blank_card',
    label: '模拟空白 SD 卡 · 首次装机引导',
    channel: 'sim-sd',
    driveLabel: 'NO_NAME (exFAT 128 GB · 未安装 Lumen)',
    cameraModel: 'DC-S5M2 (未检测到核心)',
    bodyFw: '原厂 V3.7（待刷入 V3.80 底座）',
    fwCaps: [],
    core: {
      present: false,
      filename: null,
      version: null,
      abiVer: 0,
      detectSource: '未在 /LUMIX/ 找到 LUMEN.LMD 或 CORE.LOG',
    },
    sdFirmware: { present: false, filename: null },
    kvBackup: null,
    auxPresent: [],
    installed: [],
  },
};

// ---- Hydrate Core & Plugin Catalog directly from real compiled .LMD LMET v1 blocks ----
export function buildCatalogEntryFromLmet(lmet, binaryMeta = {}) {
  const id = (lmet.pluginId || binaryMeta.id || 'CUSTOM').toUpperCase();
  const filename = (binaryMeta.filename || `${id}.LMD`).toUpperCase();
  const ver = {
    ver: lmet.version || '1.0.0',
    minAbi: lmet.coreAbiMin ?? 11,
    maxAbi: lmet.coreAbiMax ?? 0,
    size: binaryMeta.totalSize || binaryMeta.codeSize || 0,
    bss: binaryMeta.bssSize ?? 0,
    crc32: binaryMeta.wholeCrc32 || binaryMeta.crc32 || '00000000',
    commit: lmet.gitCommit || '—',
    notes: lmet.summary || '直接解析自 .LMD 内嵌 LMET v1 元数据',
    hasLmet: true,
  };
  return {
    id,
    filename,
    nameZh: lmet.titleZh || id,
    nameEn: lmet.titleEn || id,
    category: lmet.category || 'extensions',
    role: lmet.role || 'plugin',
    loadPriority: lmet.loadPriority ?? 40,
    menuPath: lmet.menuPath || '无独立菜单',
    summary: lmet.summary || '',
    requires: Array.isArray(lmet.requires) ? [...lmet.requires] : [],
    conflicts: Array.isArray(lmet.conflicts) ? [...lmet.conflicts] : [],
    auxFiles: Array.isArray(lmet.auxFiles) ? [...lmet.auxFiles] : [],
    fwReqs: Array.isArray(lmet.fwReqs) ? [...lmet.fwReqs] : [],
    guardedSetting: Boolean(lmet.flags?.guardedSetting),
    lockedIfDep: Boolean(lmet.flags?.lockedIfDep),
    hotpushSafe: Boolean(lmet.flags?.hotpushSafe),
    defaultDisabled: Boolean(lmet.flags?.defaultOff),
    verifyTier: lmet.verifyTier || 'experimental',
    lmetHydrated: true,
    versions: [ver],
  };
}

// 1. Hydrate latest LUMEN.LMD release from real compiled Core binary's LMET v1 block
if (EXTRACTED_HOOKS_META?.coreBinary?.lmet && CORE_RELEASES.length > 0) {
  const cb = EXTRACTED_HOOKS_META.coreBinary;
  const cm = cb.lmet;
  const latest = CORE_RELEASES[0];
  latest.version = cm.version || latest.version;
  if (cm.coreAbiProvided) latest.abiVer = cm.coreAbiProvided;
  latest.size = cb.totalSize || latest.size;
  latest.crc32 = cb.wholeCrc32 || latest.crc32;
  if (cm.gitCommit) latest.commit = cm.gitCommit;
  if (cm.summary) latest.highlights = cm.summary;
  latest.hasLmet = true;
}

// 2. Hydrate every catalog plugin from its real compiled .LMD LMET v1 block + binary stats
const existingIds = new Set();
for (const entry of PLUGIN_CATALOG) {
  existingIds.add(entry.id);
  const ext = EXTRACTED_PLUGIN_HOOKS[entry.id];
  const m = ext?.lmet;
  if (!m) continue;
  if (m.titleZh) entry.nameZh = m.titleZh;
  if (m.titleEn) entry.nameEn = m.titleEn;
  if (m.summary) entry.summary = m.summary;
  if (m.category) entry.category = m.category;
  if (m.role) entry.role = m.role;
  if (typeof m.loadPriority === 'number') entry.loadPriority = m.loadPriority;
  if (m.menuPath) entry.menuPath = m.menuPath;
  if (Array.isArray(m.requires)) entry.requires = [...m.requires];
  if (Array.isArray(m.conflicts)) entry.conflicts = [...m.conflicts];
  if (Array.isArray(m.auxFiles)) entry.auxFiles = [...m.auxFiles];
  if (Array.isArray(m.fwReqs)) entry.fwReqs = [...m.fwReqs];
  if (m.verifyTier) entry.verifyTier = m.verifyTier;
  if (m.flags) {
    entry.guardedSetting = Boolean(m.flags.guardedSetting);
    entry.lockedIfDep = Boolean(m.flags.lockedIfDep);
    entry.hotpushSafe = Boolean(m.flags.hotpushSafe);
    entry.defaultDisabled = Boolean(m.flags.defaultOff);
  }
  entry.lmetHydrated = true;
  if (entry.versions?.[0]) {
    const v0 = entry.versions[0];
    if (m.version) v0.ver = m.version;
    if (typeof m.coreAbiMin === 'number') v0.minAbi = m.coreAbiMin;
    if (typeof m.coreAbiMax === 'number') v0.maxAbi = m.coreAbiMax;
    if (ext.totalSize) v0.size = ext.totalSize;
    if (typeof ext.bssSize === 'number') v0.bss = ext.bssSize;
    if (ext.wholeCrc32 || ext.crc32) v0.crc32 = ext.wholeCrc32 || ext.crc32;
    if (m.gitCommit) v0.commit = m.gitCommit;
    v0.hasLmet = true;
  }
}

// 3. Auto-discover any additional .LMD with LMET v1 that wasn't manually listed in PLUGIN_CATALOG
for (const [id, ext] of Object.entries(EXTRACTED_PLUGIN_HOOKS)) {
  if (!existingIds.has(id) && ext?.lmet) {
    PLUGIN_CATALOG.push(buildCatalogEntryFromLmet(ext.lmet, ext));
    existingIds.add(id);
  }
}

// ---- Dynamic Registry & CI Sync Hydration (`registry/index.json` + `registry/studio_sync.json`) ----
let studioSyncState = {
  loaded: false,
  source_repo: 'https://github.com/LumenIO/lumen',
  source_tag: null,
  lumen_branch: 'main',
  lumen_commit: '',
  lumen_commit_short: CORE_RELEASES[0]?.commit || '—',
  lumen_commit_date: CORE_RELEASES[0]?.releasedAt || '',
  lumen_commit_subject: '',
  release_repo: 'LumenIO/lumen-studio',
  release_tag: 'lumen-builds',
  ci_run_url: null,
  stats: null,
  core_binary: null,
  wifisrv_binary: null,
  recent_commits: [],
  public_releases: [],
};

export function getStudioSync() {
  return studioSyncState;
}

export function getPluginById(id) {
  const key = String(id || '').toUpperCase();
  return PLUGIN_CATALOG.find(p => p.id === key) || null;
}

let l1PatchManifestState = null;

export function getL1PatchManifest() {
  return l1PatchManifestState;
}

export const PANASONIC_FULLFRAME_FW_URL = 'https://av.jpn.support.panasonic.com/support/global/cs/dsc/download/index4.html';

export function getLocalBuildRecipe(plugin) {
  if (!plugin) return null;
  const id = String(plugin.id || '').toUpperCase();
  const repoPath = plugin.repoPath || `plugins/${id.toLowerCase()}`;
  const fallbackAssets = (id === 'CINEA2' || id === 'LOGC3')
    ? ['dec_v37', 'dec_s1m2e']
    : (id === 'REC_MGR' ? ['dec_v37'] : []);
  const needsAssets = Array.isArray(plugin.needsAssets) && plugin.needsAssets.length
    ? [...plugin.needsAssets]
    : fallbackAssets;
  const needsV37 = needsAssets.includes('dec_v37');
  const needsS1m2e = needsAssets.includes('dec_s1m2e');

  const reasonZh = (id === 'CINEA2' || id === 'LOGC3')
    ? `${id}.LMD 在编译期会从松下官方 S1M2E 与 S5M2 V3.7 固件中提取专有 17³ 3D LUT、色调曲线与图标数据。为遵守版权与开源发布红线，公开仓库与 CI 严禁分发预编译二进制，需在你的电脑上用官方原厂包本地编译后直接拖回本页写卡。`
    : (needsV37
      ? `${id}.LMD 编译期需读取本地解密的 S5M2 V3.7 分区以核对指令锚点与规格表；你既可使用最新已验证 Release，也可随时按以下步骤在本地从源码重新编译。`
      : `${id}.LMD 为纯开源 C 插件，无需任何原厂固件即可在本地用 clang + lumen-sdk 一键编译。`);

  const osPrereqs = {
    macos: {
      label: 'macOS',
      cmd: 'brew install llvm python3\nexport PATH="$(brew --prefix llvm)/bin:$PATH"',
      note: '需要 Homebrew LLVM（含支持 AArch64 交叉编译的 clang/lld）与 Python 3.10+。',
    },
    linux: {
      label: 'Linux',
      cmd: 'sudo apt-get update && sudo apt-get install -y git clang lld python3 python3-pip',
      note: 'Ubuntu 22.04+ / Debian 12+ 自带支持 --target=aarch64-none-elf 的 clang 与 lld。',
    },
    windows: {
      label: 'Windows WSL2',
      cmd: '# 在 PowerShell 运行 wsl --install 装好 Ubuntu 后，于 WSL 终端执行：\nsudo apt-get update && sudo apt-get install -y git clang lld python3 python3-pip',
      note: 'Windows 强烈建议在 WSL2 Ubuntu 中完成构建，编译产物直接在 Windows 资源管理器拖回本页即可。',
    },
  };

  const cloneCmd = [
    'git clone https://github.com/LumenIO/lumen.git',
    'cd lumen',
    'python3 -m pip install -e ./sdk lz4 capstone',
  ].join('\n');

  const decryptLines = [];
  if (needsV37) {
    decryptLines.push(
      '# 解密 S5M2 V3.7 所需 4 个分区并自动 LZ4 解压（按需提取约 1 分钟）',
      'python3 tools/packaging/upd_extract.py \\',
      '  --upd firmware/S5m2_V37.bin --key <S5M2_AES_KEY_HEX> \\',
      '  --targets compress_pr,postboot1_r,postboot3_r,osddata --decompress-pr \\',
      '  --out work/dec_v37_full',
    );
  }
  if (needsS1m2e) {
    if (decryptLines.length) decryptLines.push('');
    decryptLines.push(
      '# 解密 S1M2E 官方固件所需 2 个分区并自动 LZ4 解压（提取原厂色彩 LUT/图标）',
      'python3 tools/packaging/upd_extract.py \\',
      '  --upd firmware/S1m2EV15.bin --key <S1M2E_AES_KEY_HEX> \\',
      '  --targets compress_pr,osdover --decompress-pr \\',
      '  --out work/dec_s1m2e_full',
    );
  }
  const decryptCmd = decryptLines.join('\n');

  const assetFlags = [];
  if (needsV37) assetFlags.push('--dec-v37 work/dec_v37_full');
  if (needsS1m2e) assetFlags.push('--dec-s1m2e work/dec_s1m2e_full');
  const buildCmd = `lumen-build build ${repoPath}${assetFlags.length ? ' ' + assetFlags.join(' ') : ''} --out ${id}.LMD`;
  const verifyCmd = `lumen-build info ${id}.LMD`;

  return {
    pluginId: id,
    filename: `${id}.LMD`,
    repoPath,
    repoSourceUrl: `https://github.com/LumenIO/lumen/tree/main/${repoPath}`,
    panasonicUrl: PANASONIC_FULLFRAME_FW_URL,
    needsAssets,
    needsV37,
    needsS1m2e,
    requiredFirmwareFiles: [
      ...(needsV37 ? [{ name: 'firmware/S5m2_V37.bin', label: 'DC-S5M2 Ver.3.7 官方固件' }] : []),
      ...(needsS1m2e ? [{ name: 'firmware/S1m2EV15.bin', label: 'DC-S1M2E Ver.1.5 官方固件' }] : []),
    ],
    reasonZh,
    osPrereqs,
    cloneCmd,
    decryptCmd,
    buildCmd,
    verifyCmd,
  };
}

export function applyStudioRegistryData(indexDoc, syncDoc, l1PatchDoc = null) {
  if (indexDoc && Array.isArray(indexDoc.plugins)) {
    const byId = new Map(PLUGIN_CATALOG.map(p => [p.id, p]));
    for (const reg of indexDoc.plugins) {
      const id = String(reg.plugin_id || '').toUpperCase();
      if (!id) continue;
      let entry = byId.get(id);
      if (!entry) {
        entry = {
          id,
          filename: `${id}.LMD`,
          nameZh: reg.title_zh || reg.title_en || id,
          nameEn: reg.title_en || id,
          category: reg.category || 'extensions',
          role: reg.role || 'plugin',
          assetTier: reg.asset_tier || 'pure_source',
          loadPriority: reg.load_priority ?? 40,
          menuPath: reg.menu_path || '无独立菜单',
          summary: reg.summary || '',
          requires: Array.isArray(reg.requires) ? [...reg.requires] : [],
          conflicts: Array.isArray(reg.conflicts) ? [...reg.conflicts] : [],
          auxFiles: Array.isArray(reg.aux_files) ? [...reg.aux_files] : [],
          fwReqs: Array.isArray(reg.fw_reqs) ? [...reg.fw_reqs] : [],
          guardedSetting: Boolean(reg.guarded_setting),
          lockedIfDep: Boolean(reg.locked_if_dep),
          hotpushSafe: Boolean(reg.hotpush_safe),
          defaultDisabled: Boolean(reg.default_off),
          verifyTier: reg.verify_tier || 'experimental',
          optionalPlugin: reg.bundle === 'optional',
          repo: reg.repo || 'https://github.com/LumenIO/lumen',
          repoPath: reg.path || '',
          needsAssets: Array.isArray(reg.needs_assets) ? [...reg.needs_assets] : [],
          releaseTag: reg.release_tag || '',
          releaseUrl: reg.release_url || '',
          releasedAt: reg.released_at || '',
          sourceReleaseDownloadUrl: reg.source_release_download_url || '',
          versions: [{
            ver: reg.version || '1.0.0',
            minAbi: reg.core_abi_min ?? 11,
            maxAbi: reg.core_abi_max ?? 0,
            size: reg.size || 0,
            bss: 0,
            crc32: reg.crc32 || '00000000',
            sha256: reg.sha256 || '',
            distPath: reg.dist_path || '',
            downloadUrl: reg.download_url || '',
            releaseTag: reg.release_tag || '',
            releaseUrl: reg.release_url || '',
            releasedAt: reg.released_at || '',
            commit: reg.git_commit || '—',
            notes: reg.summary || '',
            hasLmet: true,
          }],
        };
        PLUGIN_CATALOG.push(entry);
        byId.set(id, entry);
      } else {
        if (reg.title_zh) entry.nameZh = reg.title_zh;
        if (reg.title_en) entry.nameEn = reg.title_en;
        if (reg.summary) entry.summary = reg.summary;
        if (reg.category) entry.category = reg.category;
        if (reg.role) entry.role = reg.role;
        if (reg.asset_tier) entry.assetTier = reg.asset_tier;
        if (typeof reg.load_priority === 'number') entry.loadPriority = reg.load_priority;
        if (reg.menu_path) entry.menuPath = reg.menu_path;
        if (Array.isArray(reg.requires)) entry.requires = [...reg.requires];
        if (Array.isArray(reg.conflicts)) entry.conflicts = [...reg.conflicts];
        if (Array.isArray(reg.aux_files)) entry.auxFiles = [...reg.aux_files];
        if (Array.isArray(reg.fw_reqs)) entry.fwReqs = [...reg.fw_reqs];
        if (reg.verify_tier) entry.verifyTier = reg.verify_tier;
        if (typeof reg.guarded_setting === 'boolean') entry.guardedSetting = reg.guarded_setting;
        if (typeof reg.locked_if_dep === 'boolean') entry.lockedIfDep = reg.locked_if_dep;
        if (typeof reg.hotpush_safe === 'boolean') entry.hotpushSafe = reg.hotpush_safe;
        if (typeof reg.default_off === 'boolean') entry.defaultDisabled = reg.default_off;
        entry.optionalPlugin = reg.bundle === 'optional';
        entry.repo = reg.repo || entry.repo || 'https://github.com/LumenIO/lumen';
        entry.repoPath = reg.path || entry.repoPath || '';
        entry.needsAssets = Array.isArray(reg.needs_assets) ? [...reg.needs_assets] : (entry.needsAssets || []);
        entry.releaseTag = reg.release_tag || '';
        entry.releaseUrl = reg.release_url || '';
        entry.releasedAt = reg.released_at || '';
        entry.sourceReleaseDownloadUrl = reg.source_release_download_url || '';
        const v0 = entry.versions?.[0];
        if (v0) {
          if (reg.version) v0.ver = reg.version;
          if (typeof reg.core_abi_min === 'number') v0.minAbi = reg.core_abi_min;
          if (typeof reg.core_abi_max === 'number') v0.maxAbi = reg.core_abi_max;
          if (reg.size) v0.size = reg.size;
          if (reg.crc32) v0.crc32 = reg.crc32;
          if (reg.sha256) v0.sha256 = reg.sha256;
          if (reg.git_commit) v0.commit = reg.git_commit;
          v0.distPath = reg.dist_path || '';
          v0.downloadUrl = reg.download_url || '';
          v0.releaseTag = reg.release_tag || '';
          v0.releaseUrl = reg.release_url || '';
          v0.releasedAt = reg.released_at || '';
        }
      }
      entry.distPath = reg.dist_path || '';
      entry.downloadUrl = reg.download_url || '';
      entry.sha256 = reg.sha256 || '';
      entry.isCommunity = Boolean(reg.repo && reg.repo !== 'https://github.com/LumenIO/lumen');
    }
    PLUGIN_CATALOG.sort((a, b) => (a.loadPriority - b.loadPriority) || a.id.localeCompare(b.id));
  }

  if (syncDoc && typeof syncDoc === 'object') {
    studioSyncState = {
      ...studioSyncState,
      ...syncDoc,
      loaded: true,
    };
    if (syncDoc.core_binary && CORE_RELEASES.length > 0) {
      const cb = syncDoc.core_binary;
      const latest = CORE_RELEASES[0];
      latest.version = cb.version || latest.version;
      latest.tag = syncDoc.source_tag || latest.tag;
      latest.abiVer = cb.abi_ver || latest.abiVer;
      latest.size = cb.size || latest.size;
      latest.crc32 = cb.crc32 || latest.crc32;
      latest.sha256 = cb.sha256 || latest.sha256;
      latest.commit = cb.git_commit || syncDoc.lumen_commit_short || latest.commit;
      latest.distPath = cb.dist_path || latest.distPath || '';
      latest.downloadUrl = cb.download_url || latest.downloadUrl || '';
      if (cb.summary) latest.highlights = cb.summary;
      if (syncDoc.lumen_commit_date) latest.releasedAt = syncDoc.lumen_commit_date.slice(0, 10);
    }
  }
  if (l1PatchDoc && typeof l1PatchDoc === 'object' && l1PatchDoc.schema === 'lumen-s5m2-v37-pure-l1-v1') {
    l1PatchManifestState = l1PatchDoc;
  }
  return { catalogCount: PLUGIN_CATALOG.length, sync: studioSyncState, l1Patch: l1PatchManifestState };
}

export async function loadStudioRegistryData() {
  try {
    const [idxResp, syncResp, l1Resp] = await Promise.all([
      fetch('./registry/index.json', { cache: 'no-store' }).catch(() => null),
      fetch('./registry/studio_sync.json', { cache: 'no-store' }).catch(() => null),
      fetch('./registry/l1_patch.json', { cache: 'no-store' }).catch(() => null),
    ]);
    const idxDoc = idxResp && idxResp.ok ? await idxResp.json() : null;
    const syncDoc = syncResp && syncResp.ok ? await syncResp.json() : null;
    const l1Doc = l1Resp && l1Resp.ok ? await l1Resp.json() : null;
    return applyStudioRegistryData(idxDoc, syncDoc, l1Doc);
  } catch {
    return { catalogCount: PLUGIN_CATALOG.length, sync: studioSyncState, l1Patch: l1PatchManifestState };
  }
}
