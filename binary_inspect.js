// Lumen Studio — Real Browser Binary Parsers (LMOD v1/v2, LMET v1, UPD\0) & Web Hardware Adapters
// Supports File System Access API (SD Card), WebSerial (04DA:FFFE CDC-ACM / Lyre), and WebUSB (04DA:2370).

import { CORE_RELEASES, getPluginById } from './catalog.js';

// ---- IEEE 802.3 CRC32 (identical to zlib.crc32 & lmod_crc32) ----
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let b = 0; b < 8; b++) {
    c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[i] = c >>> 0;
}

export function crc32Update(crcState, bytes, start = 0, end = bytes.length) {
  let c = crcState >>> 0;
  for (let i = start; i < end; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  }
  return c >>> 0;
}

export function crc32(bytes, start = 0, end = bytes.length) {
  return (crc32Update(0xFFFFFFFF, bytes, start, end) ^ 0xFFFFFFFF) >>> 0;
}

export function hex32(val) {
  return (val >>> 0).toString(16).padStart(8, '0');
}

export function hex16(val) {
  return '0x' + (val & 0xFFFF).toString(16).padStart(4, '0');
}

export function hexBytes(bytes, offset = 0, length = 32) {
  const end = Math.min(bytes.length, offset + length);
  const out = [];
  for (let i = offset; i < end; i++) {
    out.push(bytes[i].toString(16).padStart(2, '0'));
  }
  return out.join(' ');
}

export function formatBytes(n) {
  if (n == null || Number.isNaN(n)) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function packSemver(verStr) {
  const parts = String(verStr || '0.0.0').replace(/^v/i, '').split('.').map(x => parseInt(x, 10) || 0);
  return (((parts[0] & 0x3FF) << 20) | ((parts[1] & 0x3FF) << 10) | (parts[2] & 0x3FF)) >>> 0;
}

export function unpackSemver(u32) {
  const major = (u32 >>> 20) & 0x3FF;
  const minor = (u32 >>> 10) & 0x3FF;
  const patch = u32 & 0x3FF;
  return `${major}.${minor}.${patch}`;
}

const td = new TextDecoder('utf-8');
const te = new TextEncoder();

function readCString(bytes, offset, maxLen) {
  let end = offset;
  const limit = Math.min(bytes.length, offset + maxLen);
  while (end < limit && bytes[end] !== 0) end++;
  return td.decode(bytes.subarray(offset, end));
}

// ---- LMET v1 Embedded Metadata Parser & Encoder ----
export const LMET_MAGIC = 0x54454D4C; // "LMET"
export const LMET_HDR_SIZE = 0x60;    // 96 B fixed header + aligned UTF-8 string pool

const ROLE_NAMES = ['plugin', 'core', 'service'];
const TIER_NAMES = ['experimental', 'qemu_verified', 'hw_verified'];
const CAT_NAMES  = ['quality', 'shoot', 'display', 'extensions', 'service', 'af'];
const FW_REQ_BITS = ['FOCUSPLUS_8SLOT', 'USBSSD_NATIVE', 'WIFI_SHMBOOT', 'EXT_TIER2'];
const MODEL_BITS  = ['S5M2', 'S5M2X', 'S9', 'S1M2E'];

export function scanLmet(bytes, start = 64, end = bytes.length) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const limit = Math.min(end, bytes.length) - LMET_HDR_SIZE;
  for (let off = (start + 3) & ~3; off <= limit; off += 4) {
    if (dv.getUint32(off, true) !== LMET_MAGIC) continue;
    const metaVer = dv.getUint16(off + 0x04, true);
    const totalSize = dv.getUint16(off + 0x06, true);
    if (metaVer !== 1 || totalSize < LMET_HDR_SIZE || off + totalSize > end) continue;
    const storedCrc = dv.getUint32(off + 0x08, true);
    const calcCrc = crc32(bytes, off + 0x0C, off + totalSize);
    if (storedCrc !== calcCrc) continue;

    const readStr = (slotIdx) => {
      const sOff = dv.getUint16(off + 0x44 + slotIdx * 4, true);
      const sLen = dv.getUint16(off + 0x44 + slotIdx * 4 + 2, true);
      if (!sLen || sOff + sLen > totalSize) return '';
      return td.decode(bytes.subarray(off + sOff, off + sOff + sLen));
    };

    const roleIdx = bytes[off + 0x0C];
    const tierIdx = bytes[off + 0x0D];
    const catIdx  = bytes[off + 0x0E];
    const fwMask  = dv.getUint32(off + 0x20, true);
    const modMask = dv.getUint32(off + 0x1C, true);
    const pFlags  = dv.getUint32(off + 0x24, true);

    const csv = (s) => s ? s.split(',').map(x => x.trim()).filter(Boolean) : [];

    return {
      offset: off,
      metaVer,
      totalSize,
      metaCrc32: hex32(storedCrc),
      crcValid: true,
      role: ROLE_NAMES[roleIdx] || `role#${roleIdx}`,
      verifyTier: TIER_NAMES[tierIdx] || 'experimental',
      category: CAT_NAMES[catIdx] || 'extensions',
      loadPriority: bytes[off + 0x0F],
      version: unpackSemver(dv.getUint32(off + 0x10, true)),
      coreAbiMin: dv.getUint16(off + 0x14, true),
      coreAbiMax: dv.getUint16(off + 0x16, true),
      coreAbiProvided: dv.getUint16(off + 0x18, true),
      targetFwVer: hex16(dv.getUint16(off + 0x1A, true)),
      targetModels: MODEL_BITS.filter((_, idx) => (modMask & (1 << idx)) !== 0),
      fwReqs: FW_REQ_BITS.filter((_, idx) => (fwMask & (1 << idx)) !== 0),
      flags: {
        guardedSetting: Boolean(pFlags & 1),
        defaultOff: Boolean(pFlags & 2),
        lockedIfDep: Boolean(pFlags & 4),
        hotpushSafe: Boolean(pFlags & 8),
      },
      pluginId: readCString(bytes, off + 0x28, 16),
      gitCommit: readCString(bytes, off + 0x38, 8),
      buildTimestamp: dv.getUint32(off + 0x40, true),
      titleZh: readStr(0),
      titleEn: readStr(1),
      summary: readStr(2),
      requires: csv(readStr(3)),
      conflicts: csv(readStr(4)),
      auxFiles: csv(readStr(5)),
      menuPath: readStr(6),
    };
  }
  return null;
}

export function encodeLmetBlock(meta) {
  const strings = [
    meta.titleZh || '',
    meta.titleEn || '',
    meta.summary || '',
    (meta.requires || []).join(','),
    (meta.conflicts || []).join(','),
    (meta.auxFiles || []).join(','),
    meta.menuPath || '',
  ].map(s => te.encode(s));

  let poolLen = 0;
  const slots = [];
  for (const s of strings) {
    slots.push({ off: LMET_HDR_SIZE + poolLen, len: s.length });
    poolLen += s.length + 1; // NUL-terminated
  }
  const totalSize = (LMET_HDR_SIZE + poolLen + 3) & ~3;
  const buf = new Uint8Array(totalSize);
  const dv = new DataView(buf.buffer);

  dv.setUint32(0x00, LMET_MAGIC, true);
  dv.setUint16(0x04, 1, true);
  dv.setUint16(0x06, totalSize, true);

  const roleIdx = Math.max(0, ROLE_NAMES.indexOf(meta.role || 'plugin'));
  const tierIdx = Math.max(0, TIER_NAMES.indexOf(meta.verifyTier || 'hw_verified'));
  const catIdx  = Math.max(0, CAT_NAMES.indexOf(meta.category || 'extensions'));
  buf[0x0C] = roleIdx;
  buf[0x0D] = tierIdx;
  buf[0x0E] = catIdx;
  buf[0x0F] = meta.loadPriority ?? 40;

  dv.setUint32(0x10, packSemver(meta.version || '1.0.0'), true);
  dv.setUint16(0x14, meta.coreAbiMin ?? 11, true);
  dv.setUint16(0x16, meta.coreAbiMax ?? 0, true);
  dv.setUint16(0x18, meta.coreAbiProvided ?? 0, true);
  dv.setUint16(0x1A, parseInt(meta.targetFwVer || '0x0374', 16), true);

  let modMask = 0;
  for (const m of (meta.targetModels || ['S5M2'])) {
    const idx = MODEL_BITS.indexOf(m);
    if (idx >= 0) modMask |= (1 << idx);
  }
  dv.setUint32(0x1C, modMask, true);

  let fwMask = 0;
  for (const req of (meta.fwReqs || [])) {
    const idx = FW_REQ_BITS.indexOf(req);
    if (idx >= 0) fwMask |= (1 << idx);
  }
  dv.setUint32(0x20, fwMask, true);

  const pFlags = (meta.guardedSetting ? 1 : 0) |
                 (meta.defaultDisabled ? 2 : 0) |
                 (meta.lockedIfDep ? 4 : 0) |
                 (meta.hotpushSafe ? 8 : 0);
  dv.setUint32(0x24, pFlags, true);

  const idBytes = te.encode((meta.pluginId || 'MOD').slice(0, 15));
  buf.set(idBytes, 0x28);
  const cmtBytes = te.encode((meta.gitCommit || 'f82c41e').slice(0, 7));
  buf.set(cmtBytes, 0x38);
  dv.setUint32(0x40, meta.buildTimestamp || Math.floor(Date.now() / 1000), true);

  for (let i = 0; i < 7; i++) {
    dv.setUint16(0x44 + i * 4, slots[i].off, true);
    dv.setUint16(0x44 + i * 4 + 2, slots[i].len, true);
    buf.set(strings[i], slots[i].off);
  }

  const calcCrc = crc32(buf, 0x0C, totalSize);
  dv.setUint32(0x08, calcCrc, true);
  return buf;
}

// ---- Real LMOD v1 / v2 Binary Parser ----
export const LMOD_MAGIC = 0x444F4D4C; // "LMOD"

export function parseLmod(buffer, filename = '') {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes.length < 64) {
    return { valid: false, error: `文件过短 (${bytes.length} B < 64 B LMOD 头)` };
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = dv.getUint32(0x00, true);
  if (magic !== LMOD_MAGIC) {
    return { valid: false, error: `魔数错误 0x${hex32(magic)}（期望 "LMOD"）` };
  }

  const abiVer     = dv.getUint16(0x04, true);
  const flags      = dv.getUint16(0x06, true);
  const targetFw   = dv.getUint32(0x08, true);
  const minApiVer  = dv.getUint32(0x0C, true);
  const loadVaLo   = dv.getUint32(0x10, true);
  const loadVaHi   = dv.getUint32(0x14, true);
  const loadVa     = (BigInt(loadVaHi) << 32n) | BigInt(loadVaLo);
  const entryOff   = dv.getUint32(0x18, true);
  const codeSize   = dv.getUint32(0x1C, true);
  const bssSize    = dv.getUint32(0x20, true);
  const hdrCrc32   = dv.getUint32(0x24, true);
  const modName    = readCString(bytes, 0x28, 16);
  const rsvdLo     = dv.getUint32(0x38, true);
  const rsvdHi     = dv.getUint32(0x3C, true);

  const relocCount = abiVer === 2 ? rsvdLo : 0;
  const expectedLen = 64 + codeSize + relocCount * 4;
  const sizeOk = bytes.length === expectedLen;
  const calcInnerCrc = crc32(bytes, 64, Math.min(bytes.length, expectedLen));
  const innerCrcOk = sizeOk && (calcInnerCrc === hdrCrc32);
  const wholeCrc = hex32(crc32(bytes));

  const lmet = scanLmet(bytes, 64, Math.min(bytes.length, 64 + codeSize));

  // Fallback fingerprint check against known historical LUMEN.LMD releases
  const knownCore = CORE_RELEASES.find(c => c.crc32 === wholeCrc);

  return {
    valid: (abiVer === 1 || abiVer === 2) && sizeOk && innerCrcOk && (abiVer === 1 ? (rsvdLo === 0 && rsvdHi === 0) : rsvdHi === 0),
    kind: 'lmod',
    filename: filename || `${modName}.LMD`,
    totalSize: bytes.length,
    wholeCrc32: wholeCrc,
    header: {
      magic: 'LMOD',
      abiVer,
      flags,
      flagNames: [
        (flags & 1) ? 'AUTO_RUN' : null,
        (flags & 2) ? 'KEEP_RESIDENT' : null,
        (flags & 4) ? 'RELOC' : null,
        (flags & 8) ? 'ONESHOT' : null,
      ].filter(Boolean),
      targetFw: hex16(targetFw),
      minApiVer,
      loadVa: '0x' + loadVa.toString(16),
      entryOff: '0x' + entryOff.toString(16),
      codeSize,
      bssSize,
      hdrCrc32: hex32(hdrCrc32),
      calcInnerCrc32: hex32(calcInnerCrc),
      innerCrcOk,
      sizeOk,
      expectedLen,
      modName,
      relocCount,
      reservedHi: rsvdHi,
    },
    lmet,
    knownCore,
    hexPreview: hexBytes(bytes, 0, 64),
    lmetHexPreview: lmet ? hexBytes(bytes, lmet.offset, Math.min(96, lmet.totalSize)) : null,
  };
}

// ---- Synthesize a Spec-Compliant .LMD Binary (LMOD v1/v2 + Embedded .rodata LMET v1) ----
export function synthesizeLmdBinary({
  pluginId,
  role = 'plugin',
  version = '1.0.0',
  coreAbiMin = 11,
  coreAbiMax = 0,
  coreAbiProvided = 0,
  category = 'shoot',
  verifyTier = 'hw_verified',
  loadPriority = 40,
  fwReqs = [],
  requires = [],
  conflicts = [],
  auxFiles = [],
  guardedSetting = false,
  defaultDisabled = false,
  lockedIfDep = false,
  hotpushSafe = true,
  titleZh = '',
  titleEn = '',
  summary = '',
  menuPath = '',
  gitCommit = 'f82c41e',
  bssSize = 1024,
}) {
  const isCore = role === 'core';
  // Minimal valid AArch64 freestanding entry stub: mov w0, #0 ; ret (8 bytes)
  const stub = new Uint8Array([0x00, 0x00, 0x80, 0x52, 0xC0, 0x03, 0x5F, 0xD6]);
  const lmet = encodeLmetBlock({
    pluginId, role, version, coreAbiMin, coreAbiMax, coreAbiProvided,
    category, verifyTier, loadPriority, fwReqs, requires, conflicts, auxFiles,
    guardedSetting, defaultDisabled, lockedIfDep, hotpushSafe,
    titleZh, titleEn, summary, menuPath, gitCommit,
  });

  const codeSize = stub.length + lmet.length; // already 4-byte aligned
  const total = new Uint8Array(64 + codeSize);
  const dv = new DataView(total.buffer);

  total.set(stub, 64);
  total.set(lmet, 64 + stub.length);
  const innerCrc = crc32(total, 64, 64 + codeSize);

  dv.setUint32(0x00, LMOD_MAGIC, true);
  dv.setUint16(0x04, isCore ? 1 : 2, true);
  dv.setUint16(0x06, isCore ? 0x01 : 0x05, true); // AUTO_RUN | (RELOC for v2)
  dv.setUint32(0x08, 0x0374, true);
  dv.setUint32(0x0C, 1, true);
  if (isCore) {
    // Slot 4 @ 0x102A00000
    dv.setUint32(0x10, 0x02A00000, true);
    dv.setUint32(0x14, 0x00000001, true);
  } else {
    dv.setUint32(0x10, 0, true);
    dv.setUint32(0x14, 0, true);
  }
  dv.setUint32(0x18, 0, true);        // entry_off
  dv.setUint32(0x1C, codeSize, true); // code_size
  dv.setUint32(0x20, bssSize, true);  // bss_size
  dv.setUint32(0x24, innerCrc, true); // crc32
  total.set(te.encode(pluginId.slice(0, 15)), 0x28);
  dv.setUint32(0x38, 0, true); // reloc_count = 0
  dv.setUint32(0x3C, 0, true); // reserved hi = 0

  return total;
}

// ---- SHA-256 Helper (Browser WebCrypto + Node crypto fallback) ----
export async function sha256Hex(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
    const hashBuf = await crypto.subtle.digest('SHA-256', u8);
    return Array.from(new Uint8Array(hashBuf))
      .map(b => b.toString(16).padStart(2, '0'))
      .join('');
  }
  const nodeCrypto = await import('node:crypto');
  return nodeCrypto.createHash('sha256').update(u8).digest('hex');
}

// ---- Boot-Guard Known V3.7 loader1 H1 Hashes (mirrors tools/guards/boot_guard.py) ----
export const STOCK_LOADER1_H1_V37 =
  'f2fd6cd3d04f30e4aa55068a76197068e06d6487853df872a63fb0b65522a7ad';

export const OPTA_LOADER1_H1_LABELS = {
  'd3539255b9550f905c0e5cfc4e412c25df4dd80bb3ad9ab73e7f4638998a0d2a': 'optA-v1 (已登记)',
  '331d79f0477562128386069cc6881a3ad84a6229a93db2bcc32fe02983a025a4': 'optA-v2 (Playback+快门)',
  '0a62902435f74a32a7c580cb19cca88f70843cf55ae17bb8c63753dfb4c4af1c': 'optA-v3 (Playback+LVF)',
  'a6f01f05cbf715bf7f5c3987efa5ec11ee8b4244d4bdfe9a19b11853512ce534': 'optA-v4 (Core-0+LVF)',
  'fba4a44f2637e0cd2db3913863e071ece4a9f170e0975a328e100e8d7254505a': 'optA-v5 (SMPEN+SD供电)',
  'a60d3bf92636dfbf08c3e48b3c732b45a85210fa3a5026e331449c482f53cad2': 'optA-v6 (Fail-Safe)',
  '98c12d5173d481cb661128bda552a16c4d6ff450880569961fcf5cfbbbc574fd': 'optA-v7 (自包含裸机SD救砖)',
  '1b241c789cfd26702d33c340f25e2cafa371e745f43519d96791d76d6f7c3400': 'optA-v8 (32位SDHCI+AF灯)',
};

const EMPTY_BOOT_PART_NAMES = new Set(['boot', 'loader2', 'loader3', 'storage']);

export function classifyLoader1H1(h1Hex) {
  const low = String(h1Hex || '').toLowerCase();
  if (!low) return { status: 'missing', ok: false, isStock: false, label: '缺失 loader1 哈希' };
  if (low === STOCK_LOADER1_H1_V37) {
    return { status: 'stock', ok: true, isStock: true, label: 'stock-v37 (官方原厂无桩)' };
  }
  if (OPTA_LOADER1_H1_LABELS[low]) {
    return { status: 'opta', ok: true, isStock: false, label: OPTA_LOADER1_H1_LABELS[low] };
  }
  return { status: 'unknown', ok: false, isStock: false, label: `未知 loader1 (${low.slice(0, 12)}…)` };
}

// ---- Real LUMIX UPD\0 Firmware Container Parser ----
export function parseUpd(buffer, filename = '') {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const upperName = (filename || '').toUpperCase();
  if (upperName === 'SD.DAT' || (upperName.endsWith('.DAT') && bytes.length === 129024)) {
    return {
      valid: false,
      blockedSecret: true,
      error: '安全红线拦截：疑似含展开 AES-5 轮密钥的 SD.DAT (129,024 B)，禁止经由网页处理或上传。',
    };
  }
  if (bytes.length < 0x400) {
    return { valid: false, error: `文件过短 (${bytes.length} B)，不是有效的 LUMIX UPD 固件容器` };
  }
  const magic = td.decode(bytes.subarray(0, 4));
  if (magic !== 'UPD\0') {
    return { valid: false, error: `容器头非 UPD\\0（读到 ${hexBytes(bytes, 0, 4)}）` };
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const blockSize = dv.getUint32(0x04, true);
  const modelId = readCString(bytes, 0x0C, 16);
  const verLo = dv.getUint16(0x1C, true);
  const verHi = dv.getUint16(0x1E, true);
  const imageDataSize = dv.getUint32(0x3C, true);
  const hdrCrc = dv.getUint32(0x40, true);

  // Locate partition table (same heuristic as tools/packaging/upd_oracle.py)
  let tableOff = -1;
  let partCount = 0;
  for (let off = 0x100; off < Math.min(bytes.length - 96, 0x1000); off += 4) {
    const cnt = dv.getUint32(off, true);
    if (cnt < 8 || cnt > 300) continue;
    const nm = readCString(bytes, off + 4, 12);
    const fl = dv.getUint32(off + 4 + 24, true);
    if (nm.length >= 2 && /^[A-Za-z0-9_.\-]+$/.test(nm) && fl <= 8) {
      tableOff = off + 4;
      partCount = cnt;
      break;
    }
  }

  const partitions = [];
  let loader1H1 = null;
  let emptyBootPartsOk = true;
  if (tableOff > 0) {
    for (let i = 0; i < partCount && tableOff + (i + 1) * 92 <= bytes.length; i++) {
      const p = tableOff + i * 92;
      const name = readCString(bytes, p, 12);
      const addrA = dv.getUint32(p + 12, true);
      const size  = dv.getUint32(p + 16, true);
      const flags = dv.getUint32(p + 24, true);
      const h1Hex = Array.from(bytes.subarray(p + 28, p + 60))
        .map(b => b.toString(16).padStart(2, '0')).join('');
      if (name === 'loader1' && i === 1) loader1H1 = h1Hex;
      if (EMPTY_BOOT_PART_NAMES.has(name) && size !== 0) emptyBootPartsOk = false;
      partitions.push({ idx: i, name, addrA, size, flags, h1Short: h1Hex.slice(0, 12) });
    }
  }

  const calcCrc = crc32(bytes, 0x200, bytes.length);
  const crcOk = calcCrc === hdrCrc;
  const isRecoveryFile = upperName === 'MC8223.UPD';
  const versionOk = isRecoveryFile ? verHi === 0x0374 : verHi >= 0x0380;
  const loader1Check = classifyLoader1H1(loader1H1);
  const bootChainOk = loader1Check.ok && emptyBootPartsOk;

  return {
    valid: crcOk && partCount >= 8 && bootChainOk,
    kind: 'upd',
    filename: filename || 'FIRMWARE.BIN',
    totalSize: bytes.length,
    modelId,
    blockSize,
    fwVersion: hex16(verHi),
    fwVersionPair: `${hex16(verLo)}/${hex16(verHi)}`,
    imageDataSize,
    hdrCrc32: hex32(hdrCrc),
    calcCrc32: hex32(calcCrc),
    crcOk,
    versionOk,
    isRecoveryFile,
    partCount,
    loader1H1,
    loader1Status: loader1Check.status,
    loader1Ok: loader1Check.ok,
    loader1Stub: loader1Check.label,
    emptyBootPartsOk,
    bootChainOk,
    partitions,
    hexPreview: hexBytes(bytes, 0, 80),
  };
}

// ---- CORE.LOG & LIST.TXT Parsers + Topological Dependency Sorter ----
export function parseCoreLog(text) {
  if (!text) return null;
  const m = (k) => {
    const r = text.match(new RegExp(`\\b${k}=([^\\s]+)`));
    return r ? r[1] : null;
  };
  const abi = parseInt(m('abi') || '0', 10);
  if (!abi && !text.includes('S5M2_CORE')) return null;
  return {
    raw: text.trim(),
    abiVer: abi,
    listed: parseInt(m('listed') || '0', 10),
    loaded: parseInt(m('loaded') || '0', 10),
    failed: parseInt(m('failed') || '0', 10),
    kvSlot: parseInt(m('kv_slot') || '0', 10),
    kvGen: parseInt(m('kv_gen') || '0', 10),
    arenaBytes: parseInt(m('arena') || '0', 10),
    hooks: parseInt(m('hooks') || '0', 10),
    seg2: m('seg2') === '1',
    lyre: m('lyre') === '1',
  };
}

export function parseListTxt(text) {
  const entries = [];
  for (const rawLine of (text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    let enabled = true;
    let body = line;
    if (body.startsWith('#')) {
      enabled = false;
      body = body.replace(/^#+\s*/, '');
    }
    const upper = body.toUpperCase();
    if (!upper.endsWith('.LMD')) continue;
    const stem = upper.slice(0, -4);
    if (!/^[A-Z0-9_\-~]{1,11}$/.test(stem)) continue;
    entries.push({ id: stem, filename: `${stem}.LMD`, enabled });
  }
  return entries;
}

export function serializeListTxt(installedList) {
  return installedList
    .map(item => `${item.enabled ? '' : '# '}${item.id}.LMD\n`)
    .join('');
}

export function checkDependencyAndConflicts(installedList) {
  const issues = [];
  const enabledIdx = new Map();
  installedList.forEach((it, idx) => {
    if (it.enabled) enabledIdx.set(it.id, idx);
  });

  for (const [id, idx] of enabledIdx.entries()) {
    const meta = getPluginById(id);
    if (!meta) continue;
    for (const req of meta.requires) {
      if (!enabledIdx.has(req)) {
        issues.push({ level: 'error', plugin: id, msg: `${id}.LMD 依赖前置服务/插件 ${req}.LMD（当前未安装或已禁用）` });
      } else if (enabledIdx.get(req) > idx) {
        issues.push({ level: 'warn', plugin: id, msg: `加载顺序错误：${req}.LMD 必须排在 ${id}.LMD 之前` });
      }
    }
    for (const conf of meta.conflicts) {
      if (enabledIdx.has(conf) && id < conf) {
        issues.push({ level: 'warn', plugin: id, msg: `运行期互斥：${id}.LMD 与 ${conf}.LMD 共享 VIP NPU 队列，建议仅启用其一` });
      }
    }
  }
  // Ordering rules documented in mods/build.py: AIFOCUS / AF65 before AFOPT
  if (enabledIdx.has('AFOPT')) {
    const optIdx = enabledIdx.get('AFOPT');
    for (const pre of ['AIFOCUS', 'AF65']) {
      if (enabledIdx.has(pre) && enabledIdx.get(pre) > optIdx) {
        issues.push({ level: 'warn', plugin: 'AFOPT', msg: `联动顺序建议：${pre}.LMD 应排在 AFOPT.LMD 之前以便自动避让` });
      }
    }
  }
  // Overlap advisory: AIFOCUS + ReID
  if (enabledIdx.has('AIFOCUS') && (enabledIdx.has('REIDSTK') || enabledIdx.has('REIDPLUS'))) {
    issues.push({ level: 'info', plugin: 'AIFOCUS', msg: 'AIFOCUS 与 ReID 同时启用时，建议在机内关闭 AIFOCUS 上游主体粘性锁人与远距裁切' });
  }
  return issues;
}

export function topoSortPlugins(installedList) {
  return [...installedList].sort((a, b) => {
    const pa = getPluginById(a.id)?.loadPriority ?? 50;
    const pb = getPluginById(b.id)?.loadPriority ?? 50;
    if (pa !== pb) return pa - pb;
    return a.id.localeCompare(b.id);
  });
}

// ---- Compatibility Resolution Engine ----
export function resolvePluginCompatibility(plugin, coreAbi, fwCaps = []) {
  // Sort versions descending by minAbi
  const sorted = [...plugin.versions].sort((a, b) => b.minAbi - a.minAbi);
  const latest = sorted[0];

  if (!coreAbi || coreAbi <= 0) {
    return {
      status: 'no_core',
      label: '需先部署 LumenCore',
      bestVersion: latest,
      latestVersion: latest,
      missingFwCaps: plugin.fwReqs.filter(c => !fwCaps.includes(c)),
      needsCoreUpgrade: true,
      requiredAbi: sorted[sorted.length - 1].minAbi,
    };
  }

  const matched = sorted.find(v => coreAbi >= v.minAbi && (v.maxAbi === 0 || coreAbi <= v.maxAbi));
  const missingFwCaps = plugin.fwReqs.filter(c => !fwCaps.includes(c));

  if (!matched) {
    const minNeeded = sorted[sorted.length - 1].minAbi;
    return {
      status: 'needs_core_upgrade',
      label: `需 Core ABI v${minNeeded}+`,
      bestVersion: null,
      latestVersion: latest,
      missingFwCaps,
      needsCoreUpgrade: true,
      requiredAbi: minNeeded,
    };
  }

  const isLegacyMatch = matched.ver !== latest.ver;
  return {
    status: missingFwCaps.length ? 'fw_cap_warn' : (isLegacyMatch ? 'legacy_compat' : 'exact'),
    label: isLegacyMatch ? `适配版 v${matched.ver} (最新需 ABI v${latest.minAbi})` : `适配 v${matched.ver}`,
    bestVersion: matched,
    latestVersion: latest,
    missingFwCaps,
    needsCoreUpgrade: isLegacyMatch,
    requiredAbi: latest.minAbi,
  };
}

// ---- Real Browser File System Access API Adapter (SD Card Direct Read/Write) ----
async function getSubDir(parent, name, create = false) {
  try {
    return await parent.getDirectoryHandle(name, { create });
  } catch {
    return null;
  }
}

async function readFileBytes(dirHandle, name) {
  try {
    const fh = await dirHandle.getFileHandle(name);
    const file = await fh.getFile();
    return new Uint8Array(await file.arrayBuffer());
  } catch {
    return null;
  }
}

async function readFileText(dirHandle, name) {
  const bytes = await readFileBytes(dirHandle, name);
  return bytes ? td.decode(bytes) : null;
}

export async function openRealSdDirectory() {
  if (!('showDirectoryPicker' in window)) {
    throw new Error('当前浏览器不支持 File System Access API（请使用 Chrome / Edge 桌面版，或改用「导出离线 LUMIX-SD.zip」手动拷卡）。');
  }
  const rootHandle = await window.showDirectoryPicker({ id: 'lumen-sd-card', mode: 'readwrite' });
  return scanRealSdDirectory(rootHandle);
}

export async function scanRealSdDirectory(rootHandle) {
  const lumixDir = await getSubDir(rootHandle, 'LUMIX', false);
  const modsDir = lumixDir ? await getSubDir(lumixDir, 'MODS', false) : null;

  // 1. Detect Core (LUMEN.LMD or legacy S5M2DK.LMD) + CORE.LOG
  let coreInfo = { present: false, filename: null, version: null, abiVer: 0, detectSource: '未在 /LUMIX/ 检测到核心文件' };
  let coreLogParsed = null;

  if (lumixDir) {
    const logTxt = await readFileText(lumixDir, 'CORE.LOG');
    if (logTxt) coreLogParsed = parseCoreLog(logTxt);

    let coreBytes = await readFileBytes(lumixDir, 'LUMEN.LMD');
    let coreName = 'LUMEN.LMD';
    if (!coreBytes) {
      coreBytes = await readFileBytes(lumixDir, 'S5M2DK.LMD');
      coreName = 'S5M2DK.LMD';
    }
    if (coreBytes) {
      const parsed = parseLmod(coreBytes, coreName);
      let abiVer = 0;
      let version = '未知';
      let commit = '—';
      const sources = [];
      if (parsed.lmet?.coreAbiProvided) {
        abiVer = parsed.lmet.coreAbiProvided;
        version = parsed.lmet.version;
        commit = parsed.lmet.gitCommit || '—';
        sources.push(`LMET v1 (ABI v${abiVer})`);
      }
      if (coreLogParsed?.abiVer) {
        if (!abiVer) abiVer = coreLogParsed.abiVer;
        sources.push(`CORE.LOG (abi=${coreLogParsed.abiVer})`);
      }
      if (parsed.knownCore) {
        if (!abiVer) abiVer = parsed.knownCore.abiVer;
        if (version === '未知') version = parsed.knownCore.version;
        commit = parsed.knownCore.commit;
        sources.push(`CRC32 指纹 (${parsed.knownCore.version})`);
      }
      coreInfo = {
        present: true,
        filename: coreName,
        version,
        abiVer: abiVer || 11,
        targetFw: parsed.header?.targetFw || '0x0374',
        crc32: parsed.wholeCrc32 || '—',
        size: coreBytes.length,
        commit,
        detectSource: sources.length ? sources.join(' + ') : 'LMOD 头解析（旧版无 LMET，建议升级）',
        coreLog: coreLogParsed?.raw || null,
        parsed,
      };
    } else if (coreLogParsed) {
      coreInfo = {
        present: false,
        filename: null,
        version: '仅残留日志',
        abiVer: coreLogParsed.abiVer,
        detectSource: `仅检测到 CORE.LOG (abi=${coreLogParsed.abiVer})，缺少 LUMEN.LMD`,
        coreLog: coreLogParsed.raw,
      };
    }
  }

  // 2. Scan LIST.TXT & /LUMIX/MODS/*.LMD
  const installed = [];
  const listedMap = new Map();
  if (modsDir) {
    const listTxt = await readFileText(modsDir, 'LIST.TXT');
    if (listTxt) {
      parseListTxt(listTxt).forEach((e, idx) => listedMap.set(e.id, { enabled: e.enabled, order: idx }));
    }
    for await (const [name, handle] of modsDir.entries()) {
      if (handle.kind !== 'file' || !name.toUpperCase().endsWith('.LMD')) continue;
      const stem = name.toUpperCase().slice(0, -4);
      const bytes = new Uint8Array(await (await handle.getFile()).arrayBuffer());
      const parsed = parseLmod(bytes, name);
      const listEntry = listedMap.get(stem);
      installed.push({
        id: stem,
        ver: parsed.lmet?.version || '未知',
        abiMin: parsed.lmet?.coreAbiMin || 1,
        enabled: listEntry ? listEntry.enabled : false,
        order: listEntry ? listEntry.order : 999,
        crc32: parsed.wholeCrc32 || '—',
        size: bytes.length,
        hasLmet: Boolean(parsed.lmet),
        lmet: parsed.lmet || null,
        valid: parsed.valid,
        parsed,
        rawBytes: bytes,
      });
    }
    installed.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  }

  // 3. Scan SD root for UPD firmware .BIN / .upd (parse 64 KiB header + partition table + loader1 h1)
  let sdFirmware = { present: false, filename: null };
  for await (const [name, handle] of rootHandle.entries()) {
    if (handle.kind !== 'file') continue;
    const upper = name.toUpperCase();
    if (!upper.endsWith('.BIN') && !upper.endsWith('.UPD')) continue;
    const file = await handle.getFile();
    if (file.size < 0x1000) continue;
    const headBytes = new Uint8Array(await file.slice(0, 65536).arrayBuffer());
    if (td.decode(headBytes.subarray(0, 4)) !== 'UPD\0') continue;
    const dv = new DataView(headBytes.buffer);
    const verHi = dv.getUint16(0x1E, true);
    const hdrCrc = dv.getUint32(0x40, true);
    const isRecoveryFile = upper === 'MC8223.UPD';

    // Parse partition table right from the 64 KiB header (no 171 MB read needed on mount)
    let tableOff = -1;
    let partCount = 0;
    for (let off = 0x100; off < Math.min(headBytes.length - 96, 0x1000); off += 4) {
      const cnt = dv.getUint32(off, true);
      if (cnt < 8 || cnt > 300) continue;
      const nm = readCString(headBytes, off + 4, 12);
      const fl = dv.getUint32(off + 4 + 24, true);
      if (nm.length >= 2 && /^[A-Za-z0-9_.\-]+$/.test(nm) && fl <= 8) {
        tableOff = off + 4;
        partCount = cnt;
        break;
      }
    }
    let loader1H1 = null;
    let emptyBootPartsOk = true;
    if (tableOff > 0) {
      for (let i = 0; i < partCount && tableOff + (i + 1) * 92 <= headBytes.length; i++) {
        const p = tableOff + i * 92;
        const pname = readCString(headBytes, p, 12);
        const psize = dv.getUint32(p + 16, true);
        if (pname === 'loader1' && i === 1) {
          loader1H1 = Array.from(headBytes.subarray(p + 28, p + 60))
            .map(b => b.toString(16).padStart(2, '0')).join('');
        }
        if (EMPTY_BOOT_PART_NAMES.has(pname) && psize !== 0) emptyBootPartsOk = false;
      }
    }
    const l1 = classifyLoader1H1(loader1H1);
    const versionOk = isRecoveryFile ? verHi === 0x0374 : verHi >= 0x0380;

    sdFirmware = {
      present: true,
      filename: name,
      modelId: readCString(headBytes, 0x0C, 16),
      fwVersion: hex16(verHi),
      size: file.size,
      crc32: hex32(hdrCrc),
      crcOk: null, // full 170.9 MB CRC32 verified on demand via verifyRealSdFirmwareFull()
      partCount,
      loader1H1,
      loader1Status: l1.status,
      loader1Ok: l1.ok,
      loader1Stub: l1.label,
      emptyBootPartsOk,
      versionOk,
      isRecoveryFile,
      changedPartitions: [],
      bootGuard: (l1.ok && emptyBootPartsOk && versionOk) ? 'header-ok' : 'gate-warn',
    };
    break;
  }

  // 3b. Scan SD root for camera ROM BACKUP (DSC->SD) EEPROM calibration .TXT files
  const romBackupFiles = [];
  for await (const [name, handle] of rootHandle.entries()) {
    if (handle.kind !== 'file') continue;
    const upper = name.toUpperCase();
    if (!upper.endsWith('.TXT')) continue;
    const file = await handle.getFile();
    if (file.size < 256 || file.size > 4 * 1024 * 1024) continue;
    const probeTxt = td.decode(new Uint8Array(await file.slice(0, 256).arrayBuffer()));
    if (!probeTxt.includes('EEPROM DATA INFORMATION')) continue;
    const fullTxt = td.decode(new Uint8Array(await file.arrayBuffer()));
    const parsed = parseRomBackupTxt(fullTxt, name);
    if (parsed.valid) romBackupFiles.push(parsed);
  }
  romBackupFiles.sort((a, b) => a.filename.localeCompare(b.filename));

  // 4. KV & Auxiliary files
  const auxPresent = [];
  let kvBackup = null;
  if (lumixDir) {
    const udA = await readFileBytes(lumixDir, 'UD_A.BIN');
    const udB = await readFileBytes(lumixDir, 'UD_B.BIN');
    if (udA || udB) {
      kvBackup = {
        udA: udA ? `UD_A.BIN (${formatBytes(udA.length)})` : '缺失',
        udB: udB ? `UD_B.BIN (${formatBytes(udB.length)})` : '缺失',
      };
    }
    if (await readFileBytes(lumixDir, 'REID.BIN')) auxPresent.push('\\LUMIX\\REID.BIN');
    if (await readFileBytes(lumixDir, 'FACE.BIN')) auxPresent.push('\\LUMIX\\FACE.BIN');
    if (await readFileBytes(lumixDir, 'HUMAN8.VPM')) auxPresent.push('\\LUMIX\\HUMAN8.VPM');
    if (await readFileBytes(lumixDir, 'WIFISRV.ELF')) auxPresent.push('\\LUMIX\\WIFISRV.ELF');
    if (await getSubDir(lumixDir, 'SHUTTER', false)) auxPresent.push('\\LUMIX\\SHUTTER\\*.RAW');
    if (await getSubDir(lumixDir, 'LUT', false)) auxPresent.push('\\LUMIX\\LUT\\LIST1\\*.CUBE');
  }

  return {
    id: 'real-sd',
    label: `真实 SD 卡 · ${rootHandle.name}`,
    channel: 'real-sd',
    rootHandle,
    driveLabel: `${rootHandle.name} (浏览器本地直写)`,
    cameraModel: sdFirmware.modelId ? `DC-S5M2 (${sdFirmware.modelId})` : 'DC-S5M2 (MC8223)',
    bodyFw: sdFirmware.present ? `卡上固件 ${sdFirmware.fwVersion}` : '由机身 NAND 决定（需按需核对底包能力）',
    fwCaps: coreInfo.abiVer >= 15 ? ['FOCUSPLUS_8SLOT', 'USBSSD_NATIVE', 'WIFI_SHMBOOT', 'EXT_TIER2'] : ['FOCUSPLUS_8SLOT'],
    core: coreInfo,
    sdFirmware,
    romBackupFiles,
    kvBackup,
    auxPresent,
    installed,
  };
}

export async function ensureSdWritePermission(rootHandle) {
  if (!rootHandle) throw new Error('尚未挂载真实 SD 卡目录');
  if (typeof rootHandle.queryPermission === 'function') {
    const cur = await rootHandle.queryPermission({ mode: 'readwrite' });
    if (cur === 'granted') return true;
    if (typeof rootHandle.requestPermission === 'function') {
      const req = await rootHandle.requestPermission({ mode: 'readwrite' });
      if (req === 'granted') return true;
    }
    throw new Error('SD 卡目录写入权限未授权，请在浏览器弹窗中允许读写访问后重试');
  }
  return true;
}

const SD_STREAM_CHUNK = 4 * 1024 * 1024; // 4 MiB streaming chunks for 170.9 MB firmware writes

// Write bytes to SD card path with chunked streaming + mandatory byte-for-byte readback + CRC32 verification
export async function writeRealSdFileWithVerify(rootHandle, segments, dataBytes, onProgress) {
  await ensureSdWritePermission(rootHandle);
  const filename = segments[segments.length - 1];
  const upperName = String(filename || '').toUpperCase();
  if (upperName === 'SD.DAT' || (upperName.endsWith('.DAT') && dataBytes.length === 129024)) {
    throw new Error('安全红线拦截：禁止通过网页向 SD 卡写入含 AES-5 轮密钥的 SD.DAT');
  }

  let dir = rootHandle;
  for (let i = 0; i < segments.length - 1; i++) {
    dir = await dir.getDirectoryHandle(segments[i], { create: true });
  }
  const expectedCrc = crc32(dataBytes);
  const total = dataBytes.length;
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  onProgress?.(4, `正在写入 /${segments.join('/')} (${formatBytes(total)})…`);

  const fh = await dir.getFileHandle(filename, { create: true });
  const writable = await fh.createWritable();
  try {
    if (total <= SD_STREAM_CHUNK) {
      await writable.write(dataBytes);
      onProgress?.(48, `写入完成 (${formatBytes(total)})，准备逐字节回读…`);
    } else {
      let off = 0;
      let lastReport = 0;
      while (off < total) {
        const end = Math.min(off + SD_STREAM_CHUNK, total);
        await writable.write(dataBytes.subarray(off, end));
        off = end;
        const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
        if (off === total || now - lastReport >= 350) {
          lastReport = now;
          const dt = Math.max((now - t0) / 1000, 0.001);
          const mbps = (off / (1024 * 1024)) / dt;
          const pct = Math.round(5 + (off / total) * 45);
          onProgress?.(pct, `流式写入 ${formatBytes(off)} / ${formatBytes(total)} (${mbps.toFixed(1)} MB/s)`);
        }
      }
    }
    await writable.close();
  } catch (err) {
    try { await writable.abort(); } catch {}
    throw err;
  }

  onProgress?.(54, '正在分块回读卡上字节并比对 CRC32…');
  const file = await fh.getFile();
  if (file.size !== total) {
    if (!PROTECTED_SD_DELETE_NAMES.has(upperName)) {
      try { await dir.removeEntry(filename); } catch {}
    }
    throw new Error(`写卡回读长度不一致！期望 ${total} B，卡上实读 ${file.size} B（已自动清理损坏文件）`);
  }

  let crcState = 0xFFFFFFFF;
  let byteExact = true;
  let readOff = 0;
  let lastReadReport = 0;
  const tRead = typeof performance !== 'undefined' ? performance.now() : Date.now();

  while (readOff < total) {
    const end = Math.min(readOff + SD_STREAM_CHUNK, total);
    const sliceBuf = new Uint8Array(await file.slice(readOff, end).arrayBuffer());
    const expectedSlice = dataBytes.subarray(readOff, end);
    if (sliceBuf.length !== expectedSlice.length) {
      byteExact = false;
      break;
    }
    for (let i = 0; i < sliceBuf.length; i++) {
      if (sliceBuf[i] !== expectedSlice[i]) { byteExact = false; break; }
    }
    if (!byteExact) break;
    crcState = crc32Update(crcState, sliceBuf);
    readOff = end;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (total > SD_STREAM_CHUNK && (readOff === total || now - lastReadReport >= 350)) {
      lastReadReport = now;
      const dt = Math.max((now - tRead) / 1000, 0.001);
      const mbps = (readOff / (1024 * 1024)) / dt;
      const pct = Math.round(55 + (readOff / total) * 43);
      onProgress?.(pct, `逐字节回读校验 ${formatBytes(readOff)} / ${formatBytes(total)} (${mbps.toFixed(1)} MB/s)`);
    }
  }

  const actualCrc = (crcState ^ 0xFFFFFFFF) >>> 0;
  if (!byteExact || actualCrc !== expectedCrc) {
    if (!PROTECTED_SD_DELETE_NAMES.has(upperName)) {
      try { await dir.removeEntry(filename); } catch {}
    }
    throw new Error(`写卡回读校验失败！期望 CRC32=${hex32(expectedCrc)}，卡上实读=${hex32(actualCrc)}（已自动清理损坏文件）`);
  }
  onProgress?.(100, `回读逐字节一致 · CRC32=0x${hex32(actualCrc)} OK`);
  return { filename, size: file.size, crc32: hex32(actualCrc), verified: true };
}

const PROTECTED_SD_DELETE_NAMES = new Set(['UD_A.BIN', 'UD_B.BIN', 'WIFI.CFG', 'DCIM', 'LUMEN.LMD', 'SD.DAT']);

export async function deleteRealSdFile(rootHandle, segments) {
  await ensureSdWritePermission(rootHandle);
  if (!Array.isArray(segments) || segments.length === 0) {
    throw new Error('无效的 SD 卡删除路径');
  }
  for (const s of segments) {
    if (!s || s === '.' || s === '..' || /[\\/]/.test(s)) {
      throw new Error(`非法路径段: ${s}`);
    }
  }
  const filename = segments[segments.length - 1];
  if (PROTECTED_SD_DELETE_NAMES.has(filename.toUpperCase())) {
    throw new Error(`安全护栏拦截：禁止删除受保护文件 ${filename}`);
  }
  let dir = rootHandle;
  for (let i = 0; i < segments.length - 1; i++) {
    dir = await dir.getDirectoryHandle(segments[i], { create: false });
  }
  await dir.removeEntry(filename);
  return { deleted: true, path: `/${segments.join('/')}` };
}

// Stream-verify an existing root .BIN / MC8223.upd on a real SD card without allocating 171 MiB RAM
export async function verifyRealSdFirmwareFull(rootHandle, filename, onProgress) {
  const fh = await rootHandle.getFileHandle(filename, { create: false });
  const file = await fh.getFile();
  if (file.size < 0x400) throw new Error(`/${filename} 体积过小 (${file.size} B)`);

  const head = new Uint8Array(await file.slice(0, Math.min(65536, file.size)).arrayBuffer());
  if (td.decode(head.subarray(0, 4)) !== 'UPD\0') throw new Error(`/${filename} 非 UPD\\0 容器`);
  const dv = new DataView(head.buffer);
  const verHi = dv.getUint16(0x1E, true);
  const hdrCrc = dv.getUint32(0x40, true);
  const modelId = readCString(head, 0x0C, 16);
  const isRecoveryFile = filename.toUpperCase() === 'MC8223.UPD';
  const versionOk = isRecoveryFile ? verHi === 0x0374 : verHi >= 0x0380;

  let tableOff = -1;
  let partCount = 0;
  for (let off = 0x100; off < Math.min(head.length - 96, 0x1000); off += 4) {
    const cnt = dv.getUint32(off, true);
    if (cnt < 8 || cnt > 300) continue;
    const nm = readCString(head, off + 4, 12);
    const fl = dv.getUint32(off + 4 + 24, true);
    if (nm.length >= 2 && /^[A-Za-z0-9_.\-]+$/.test(nm) && fl <= 8) {
      tableOff = off + 4;
      partCount = cnt;
      break;
    }
  }
  let loader1H1 = null;
  let emptyBootPartsOk = true;
  if (tableOff > 0) {
    for (let i = 0; i < partCount && tableOff + (i + 1) * 92 <= head.length; i++) {
      const p = tableOff + i * 92;
      const pname = readCString(head, p, 12);
      const psize = dv.getUint32(p + 16, true);
      if (pname === 'loader1' && i === 1) {
        loader1H1 = Array.from(head.subarray(p + 28, p + 60))
          .map(b => b.toString(16).padStart(2, '0')).join('');
      }
      if (EMPTY_BOOT_PART_NAMES.has(pname) && psize !== 0) emptyBootPartsOk = false;
    }
  }
  const l1 = classifyLoader1H1(loader1H1);

  let crcState = 0xFFFFFFFF;
  let off = 0x200;
  const total = file.size;
  let lastReport = 0;
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  while (off < total) {
    const end = Math.min(off + SD_STREAM_CHUNK, total);
    const chunk = new Uint8Array(await file.slice(off, end).arrayBuffer());
    crcState = crc32Update(crcState, chunk);
    off = end;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (off === total || now - lastReport >= 350) {
      lastReport = now;
      const dt = Math.max((now - t0) / 1000, 0.001);
      const mbps = ((off - 0x200) / (1024 * 1024)) / dt;
      onProgress?.(Math.round((off / total) * 100), `正在流式校验 /${filename}: ${formatBytes(off)} / ${formatBytes(total)} (${mbps.toFixed(1)} MB/s)`);
    }
  }
  const calcCrc = (crcState ^ 0xFFFFFFFF) >>> 0;
  const crcOk = calcCrc === hdrCrc;

  return {
    filename,
    modelId,
    fwVersion: hex16(verHi),
    size: total,
    hdrCrc32: hex32(hdrCrc),
    calcCrc32: hex32(calcCrc),
    crcOk,
    versionOk,
    partCount,
    loader1H1,
    loader1Ok: l1.ok,
    loader1Status: l1.status,
    loader1Stub: l1.label,
    emptyBootPartsOk,
    bootChainOk: l1.ok && emptyBootPartsOk,
    allOk: crcOk && versionOk && l1.ok && emptyBootPartsOk,
  };
}

// Route auxiliary files (.cube, .raw, REID.BIN, FACE.BIN, HUMAN8.VPM, WIFISRV.ELF) to exact S5M2 SD paths
export function routeAuxFileToSdPath(filename, byteLength = 0) {
  const raw = String(filename || '').trim();
  const upper = raw.toUpperCase();
  if (!raw) throw new Error('文件名为空');
  if (upper === 'SD.DAT' || (upper.endsWith('.DAT') && byteLength === 129024)) {
    throw new Error('安全红线拦截：禁止经由网页上传含密钥的 SD.DAT');
  }
  const directLumix = new Set(['REID.BIN', 'FACE.BIN', 'HUMAN8.VPM', 'WIFISRV.ELF']);
  if (directLumix.has(upper)) {
    return { segments: ['LUMIX', upper], relPath: upper, label: `/LUMIX/${upper}` };
  }
  const make83 = (name, ext) => {
    const base = name.replace(/\.[^.]+$/, '').toUpperCase().replace(/[^A-Z0-9_]/g, '').slice(0, 8) || 'FILE1';
    return `${base}.${ext}`;
  };
  if (upper.endsWith('.CUBE')) {
    const f = make83(raw, 'CUBE');
    return { segments: ['LUMIX', 'LUT', 'LIST1', f], relPath: `LUT/LIST1/${f}`, label: `/LUMIX/LUT/LIST1/${f}` };
  }
  if (upper.endsWith('.RAW')) {
    const f = make83(raw, 'RAW');
    return { segments: ['LUMIX', 'SHUTTER', f], relPath: `SHUTTER/${f}`, label: `/LUMIX/SHUTTER/${f}` };
  }
  throw new Error(`不支持的配套文件类型：${raw}（支持 .cube LUT、.raw 快门音、REID.BIN、FACE.BIN、HUMAN8.VPM、WIFISRV.ELF）`);
}

// Backup UD_A.BIN, UD_B.BIN, LIST.TXT, CORE.LOG from real SD card into a downloadable ZIP
export async function backupRealSdConfigAndLogs(rootHandle) {
  const lumixDir = await getSubDir(rootHandle, 'LUMIX', false);
  if (!lumixDir) throw new Error('当前 SD 卡不存在 /LUMIX 目录');
  const modsDir = await getSubDir(lumixDir, 'MODS', false);
  const files = [];
  for (const name of ['UD_A.BIN', 'UD_B.BIN', 'CORE.LOG']) {
    const b = await readFileBytes(lumixDir, name);
    if (b) files.push({ path: `LUMIX/${name}`, data: b });
  }
  if (modsDir) {
    const listB = await readFileBytes(modsDir, 'LIST.TXT');
    if (listB) files.push({ path: 'LUMIX/MODS/LIST.TXT', data: listB });
  }
  if (!files.length) throw new Error('SD 卡 /LUMIX 目录内暂无可备份的 KV 或日志文件');
  return { zipBytes: buildZipArchive(files), entries: files.map(f => f.path) };
}

// ---- Real WebSerial CDC-ACM (04DA:FFFE) Strict-Whitelist Adapter ----
const CDC_FORBIDDEN = ['write_rom', 'write_fix', 'write_adj', 'write_ow', 'eb ', 'erase'];

export async function connectWebSerialCdc() {
  if (!('serial' in navigator)) {
    throw new Error('当前浏览器不支持 WebSerial API（请使用 Chrome / Edge 桌面版连接开启 USBCDC.LMD 的相机）。');
  }
  const port = await navigator.serial.requestPort({
    filters: [{ usbVendorId: 0x04DA, usbProductId: 0xFFFE }],
  });
  await port.open({ baudRate: 115200, dataBits: 8, stopBits: 1, parity: 'none' });
  await port.setSignals({ dataTerminalReady: true, requestToSend: true });

  const writer = port.writable.getWriter();
  const reader = port.readable.getReader();

  async function sendCmd(cmd) {
    const low = cmd.toLowerCase().trim();
    if (low) {
      if (/[;\n\r|&]/.test(low) || CDC_FORBIDDEN.some(b => low.startsWith(b.trim()))) {
        throw new Error(`安全红线拦截禁止命令: ${cmd}`);
      }
      if (!low.startsWith('version') && !low.startsWith('dq ') && !low.startsWith('eq ')) {
        throw new Error(`命令不在严格白名单内 (version/dq/eq): ${cmd}`);
      }
    }
    await writer.write(te.encode(cmd + '\r'));
    let acc = '';
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) acc += td.decode(value, { stream: true });
      if (acc.trim().endsWith('>')) return acc;
    }
    throw new Error(`CDC-ACM 响应超时 (${cmd})`);
  }

  try {
    await sendCmd('');
    // Read LYR5 discovery header @ 0x1035A0000 (first 32 bytes: magic, ver, flags, fw_ver, abi_ver)
    const lyrTxt = await sendCmd('dq 1035A0000 1035A0010');
    const matches = [...lyrTxt.matchAll(/([0-9A-Fa-f]{16}):\s*([0-9A-Fa-f]{16})\s+([0-9A-Fa-f]{16})/g)];
    if (!matches.length) throw new Error('未能解析 LYR5 发现头，请确认已开启 ABI v15 扩展底座与 USBCDC.LMD');

    const words = [];
    for (const m of matches) {
      const w1 = BigInt('0x' + m[2]);
      const w2 = BigInt('0x' + m[3]);
      words.push(Number(w1 & 0xFFFFFFFFn), Number((w1 >> 32n) & 0xFFFFFFFFn));
      words.push(Number(w2 & 0xFFFFFFFFn), Number((w2 >> 32n) & 0xFFFFFFFFn));
    }
    const [magic, ver, flags, fwVer, abiVer] = words;
    if (magic !== 0x3552594C) {
      throw new Error(`0x1035A0000 魔数不是 LYR5 (读到 0x${hex32(magic)})`);
    }
    return {
      port,
      writer,
      reader,
      sendCmd,
      discovery: {
        ver,
        flags,
        writeEn: Boolean(flags & 2),
        fwVer: hex16(fwVer),
        abiVer,
      },
    };
  } catch (err) {
    reader.releaseLock();
    writer.releaseLock();
    await port.close();
    throw err;
  }
}

export function detectClientPlatform() {
  if (typeof navigator === 'undefined') return 'other';
  const raw = String(navigator.userAgentData?.platform || navigator.platform || navigator.userAgent || '').toLowerCase();
  if (raw.includes('win')) return 'windows';
  if (raw.includes('mac')) return 'macos';
  if (raw.includes('linux') && !raw.includes('android')) return 'linux';
  return 'other';
}

export function getBrowserCapabilities() {
  return {
    fsAccess: typeof window !== 'undefined' && 'showDirectoryPicker' in window,
    webSerial: typeof navigator !== 'undefined' && 'serial' in navigator,
    webUsb: typeof navigator !== 'undefined' && 'usb' in navigator,
    isHttps: typeof location !== 'undefined' && location.protocol === 'https:',
    platform: detectClientPlatform(),
  };
}

// ---- Real Wi-Fi DevServer HTTP/1.1 Adapter (WIFISRV.ELF @ http://192.168.54.1:8765) ----
// Matches mods/wifi_server/wifisrv.c + wifisrv_parity.h & tools/lumen_wifi.py 1-to-1
// (CORS Access-Control-Allow-Origin: * & Access-Control-Allow-Private-Network: true).
export const WIFI_SD_PUT_MAX = 8 * 1024 * 1024;   // S5M2_WIFI_SD_PUT_MAX (8 MiB \LUMIX\ asset put)
export const WIFI_FW_CHUNK_MAX = 256 * 1024;      // S5M2_WIFI_STAGING_CAP (256 KiB streaming chunk)
export const WIFI_FW_MAX_SIZE = 256 * 1024 * 1024; // S5M2_WIFI_FW_MAX_SIZE (256 MiB root .BIN cap)

function normalizeWifiBase(hostInput) {
  let s = String(hostInput || '192.168.54.1:8765').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(s)) s = `http://${s}`;
  return s;
}

async function wifiFetch(baseUrl, path, token, { method = 'GET', body = null, headers = {}, timeoutMs = 10000, rawBytes = false, allowHttpStatuses = [] } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...headers,
      },
      body,
      mode: 'cors',
      cache: 'no-store',
      signal: ctrl.signal,
    });
    if (rawBytes) {
      const buf = new Uint8Array(await resp.arrayBuffer());
      if (!resp.ok && !allowHttpStatuses.includes(resp.status)) {
        const errTxt = td.decode(buf).slice(0, 140);
        let j = null;
        try { j = JSON.parse(errTxt); } catch {}
        throw new Error(j?.error || `HTTP ${resp.status}: ${errTxt}`);
      }
      return { status: resp.status, bytes: buf, headers: resp.headers };
    }
    const text = await resp.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    if (!resp.ok && !allowHttpStatuses.includes(resp.status)) {
      throw new Error(json?.error || `HTTP ${resp.status}: ${text.slice(0, 140)}`);
    }
    return { status: resp.status, text, json, headers: resp.headers };
  } catch (err) {
    if (err.name === 'AbortError') {
      throw new Error(`连接 ${baseUrl} 超时（请确认电脑已连接相机 Wi-Fi 热点且已开启 WIFISRV）`);
    }
    if (typeof location !== 'undefined' && location.protocol === 'https:' && baseUrl.startsWith('http://')) {
      throw new Error('HTTPS 网页访问局域网 HTTP 相机被浏览器混合内容策略拦截：请在浏览器站点设置允许「不安全内容」，或改用本地 http://127.0.0.1:4174/ 预览');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function parseHexFwVer(val) {
  if (typeof val === 'number') return hex16(val);
  const s = String(val || '').trim().replace(/^0x/i, '');
  if (!s) return '0x0374';
  const n = parseInt(s, 16);
  return Number.isNaN(n) ? '0x0374' : hex16(n);
}

export async function connectWifiDevServer(hostInput = '192.168.54.1:8765', token = '123456') {
  const baseUrl = normalizeWifiBase(hostInput);
  // Prefer upgraded /api/v1/info (ABI v15 USB-parity telemetry), gracefully fall back to /api/v1/ping
  const infoRes = await wifiFetch(baseUrl, '/api/v1/info', token, { timeoutMs: 5000 }).catch(() => null);
  const pingRes = infoRes ? null : await wifiFetch(baseUrl, '/api/v1/ping', token, { timeoutMs: 5000 });
  const p = (infoRes?.json || pingRes?.json || {});
  const caps = Array.isArray(p.capabilities) ? p.capabilities : [];
  const hasSdInfo = caps.includes('sd_info') || caps.includes('sd_list');
  const hasFwStream = caps.includes('fw_stream');
  const hasSdDel = caps.includes('sd_del');
  const hasSdGet = caps.includes('sd_get');

  const [ledgerRes, sdInfoRes, coreLogRes] = await Promise.all([
    wifiFetch(baseUrl, '/api/v1/ledger', token, { timeoutMs: 5000 }).catch(() => ({ json: null })),
    hasSdInfo ? wifiFetch(baseUrl, '/api/v1/sd/info', token, { timeoutMs: 12000 }).catch(() => ({ json: null })) : Promise.resolve({ json: null }),
    wifiFetch(baseUrl, hasSdGet ? '/api/v1/log?source=core' : '/api/v1/log', token, { timeoutMs: 6000 })
      .catch(() => wifiFetch(baseUrl, '/api/v1/log', token, { timeoutMs: 5000 }).catch(() => ({ text: '' }))),
  ]);

  // Note: wifisrv.c returns `plugins` array (up to 64 inline slots)
  const livePlugins = Array.isArray(ledgerRes.json?.plugins)
    ? ledgerRes.json.plugins
    : (Array.isArray(ledgerRes.json?.records) ? ledgerRes.json.records : []);
  const liveById = new Map();
  for (const r of livePlugins) {
    const stem = String(r.name || '').toUpperCase().replace(/\.LMD$/, '');
    if (stem) liveById.set(stem, r);
  }

  const sdInfo = sdInfoRes.json?.ok ? sdInfoRes.json : null;
  let installed = [];

  if (sdInfo && Array.isArray(sdInfo.mods)) {
    installed = sdInfo.mods.map(m => {
      const stem = String(m.name || '').toUpperCase().replace(/\.LMD$/, '');
      const live = liveById.get(stem);
      const cat = getPluginById(stem);
      return {
        id: stem,
        ver: cat?.versions?.[0]?.ver || (live ? '已加载' : 'SD 卡'),
        abiMin: Number(m.abi_ver || p.abi_ver || 15),
        enabled: Boolean(m.enabled),
        crc32: String(m.crc32 || (live ? live.crc32 : '—')).replace(/^0x/i, ''),
        size: Number(m.size || live?.code_size || 0),
        hasLmet: false,
        existsOnSd: m.exists !== false,
      };
    }).filter(x => x.id);
  } else {
    installed = livePlugins.map(r => {
      const stem = String(r.name || '').toUpperCase().replace(/\.LMD$/, '');
      return {
        id: stem,
        ver: '实时加载',
        abiMin: Number(p.abi_ver || 15),
        enabled: Number(r.status) === 0,
        crc32: typeof r.crc32 === 'number' ? hex32(r.crc32) : String(r.crc32 || '—').replace(/^0x/i, ''),
        size: Number(r.code_size || 0),
        hasLmet: false,
      };
    }).filter(x => x.id);
  }

  // Root firmware status directly from /api/v1/sd/info
  let sdFirmware = { present: false, filename: null };
  if (sdInfo && Array.isArray(sdInfo.root_fw) && sdInfo.root_fw.length > 0) {
    const rf = sdInfo.root_fw[0];
    sdFirmware = {
      present: true,
      filename: rf.name,
      modelId: rf.model || 'MC8223',
      fwVersion: parseHexFwVer(rf.fw_version),
      size: Number(rf.size || 0),
      crc32: String(rf.header_crc32 || '—').replace(/^0x/i, ''),
      crcOk: Boolean(rf.valid_upd),
      loader1Stub: rf.is_recovery ? 'stock-v37 (官方原厂盲刷卡)' : 'stock-v37 (Wi-Fi 实读 SD 根头)',
      changedPartitions: [],
    };
  }

  const sys = sdInfo?.system || {};
  const kvBackup = (sys.ud_a?.exists || sys.ud_b?.exists) ? {
    udA: sys.ud_a?.exists ? `UD_A.BIN (${formatBytes(sys.ud_a.size)})` : '缺失',
    udB: sys.ud_b?.exists ? `UD_B.BIN (${formatBytes(sys.ud_b.size)})` : '缺失',
  } : null;

  const auxPresent = [];
  if (sys.reid_bin?.exists) auxPresent.push('\\LUMIX\\REID.BIN');
  if (sys.face_bin?.exists) auxPresent.push('\\LUMIX\\FACE.BIN');
  if (sys.wifisrv?.exists || true) auxPresent.push('\\LUMIX\\WIFISRV.ELF');
  if (Array.isArray(sdInfo?.luts_dirs) && sdInfo.luts_dirs.length) auxPresent.push('\\LUMIX\\LUT\\LIST1\\*.CUBE');
  if (Number(sdInfo?.sounds_count || 0) > 0) auxPresent.push('\\LUMIX\\SHUTTER\\*.RAW');

  const coreCrc = String(sys.core?.crc32 || 'live-shm').replace(/^0x/i, '');
  const coreSize = Number(sys.core?.size || 189672);
  const abiVer = Number(p.abi_ver || 15);
  const driveIdx = Number(p.active_drive ?? sdInfo?.active_drive ?? 0);

  return {
    id: 'real-wifi',
    label: `真实 Wi-Fi · ${baseUrl.replace(/^https?:\/\//, '')}`,
    channel: 'real-wifi',
    driveLabel: `Wi-Fi · ${baseUrl.replace(/^https?:\/\//, '')} (SD 槽 ${driveIdx + 1})`,
    cameraModel: `DC-S5M2 (${p.model || 'MC8223'})`,
    bodyFw: `RTOS 基准 ${parseHexFwVer(p.fw_ver)} (Wi-Fi WIFISRV 在线${hasFwStream ? ' · 全功能对等' : ' · 旧版'})`,
    fwCaps: ['FOCUSPLUS_8SLOT', 'USBSSD_NATIVE', 'WIFI_SHMBOOT', 'EXT_TIER2'],
    wifiState: {
      host: baseUrl.replace(/^https?:\/\//, ''),
      baseUrl,
      token,
      ssid: p.ap_ssid || p.ssid || 'LUMEN-AP',
      sdPutMaxBytes: Number(p.sd_put_max || WIFI_SD_PUT_MAX),
      stagingCap: Number(p.staging_cap || WIFI_FW_CHUNK_MAX),
      fwMaxSize: Number(p.fw_max_size || WIFI_FW_MAX_SIZE),
      capabilities: caps,
      capFlags: Number(p.cap_flags || 0),
      supportsFirmwareRootBin: hasFwStream,
      supportsSdInfo: hasSdInfo,
      supportsSdDelete: hasSdDel,
      supportsSdGet: hasSdGet,
      activeDrive: driveIdx,
      themeId: typeof p.theme_id === 'number' ? p.theme_id : -1,
      info: p,
    },
    core: {
      present: true,
      filename: 'LUMEN.LMD',
      version: abiVer >= 15 ? '0.2.6' : `ABI v${abiVer}`,
      abiVer,
      targetFw: parseHexFwVer(p.fw_ver),
      crc32: coreCrc,
      size: coreSize,
      commit: 'live',
      detectSource: infoRes
        ? `Wi-Fi 实机 /api/v1/info + /api/v1/sd/info (abi=${abiVer} · loaded=${p.loaded_count ?? installed.length} · ${caps.length} 项能力)`
        : `Wi-Fi 实机 /api/v1/ping (abi=${abiVer} · loaded=${p.loaded_count ?? installed.length})`,
      coreLog: (coreLogRes.text || '').trim() || null,
    },
    sdFirmware,
    kvBackup,
    auxPresent,
    installed,
  };
}

export async function wifiPushPlugin(baseUrl, token, filename, bytes, persist = true) {
  return wifiFetch(baseUrl, '/api/v1/push', token, {
    method: 'POST',
    body: bytes,
    headers: {
      'X-Plugin-Name': filename.toUpperCase(),
      'X-Persist': persist ? '1' : '0',
      'Content-Type': 'application/octet-stream',
    },
    timeoutMs: 15000,
  });
}

export async function wifiUpdateSystem(baseUrl, token, target, bytes) {
  return wifiFetch(baseUrl, '/api/v1/update', token, {
    method: 'POST',
    body: bytes,
    headers: {
      'X-Update-Target': target, // 'core' | 'wifisrv'
      'Content-Type': 'application/octet-stream',
    },
    timeoutMs: 25000,
  });
}

export async function wifiSdPut(baseUrl, token, relPath, bytes) {
  if (bytes.length > WIFI_SD_PUT_MAX) {
    throw new Error(`文件超过单次 \\LUMIX\\ 资源上传上限 (${formatBytes(bytes.length)} > 8.0 MB)`);
  }
  const c = hex32(crc32(bytes));
  return wifiFetch(baseUrl, '/api/v1/sd/put', token, {
    method: 'POST',
    body: bytes,
    headers: {
      'X-Sd-Path': relPath,
      'X-File-Crc32': `0x${c}`,
      'Content-Type': 'application/octet-stream',
    },
    timeoutMs: 60000,
  });
}

export async function wifiSdGet(baseUrl, token, path, { offset = 0, len = 0 } = {}) {
  const qs = new URLSearchParams({ path });
  if (offset > 0) qs.set('offset', String(offset));
  if (len > 0) qs.set('len', String(len));
  return wifiFetch(baseUrl, `/api/v1/sd/get?${qs.toString()}`, token, {
    method: 'GET',
    rawBytes: true,
    timeoutMs: 30000,
  });
}

export async function wifiSdDelete(baseUrl, token, path) {
  return wifiFetch(baseUrl, '/api/v1/sd/delete', token, {
    method: 'POST',
    body: '',
    headers: { 'X-Sd-Path': path },
    timeoutMs: 15000,
  });
}

export async function wifiFwAbort(baseUrl, token) {
  return wifiFetch(baseUrl, '/api/v1/fw/abort', token, {
    method: 'POST',
    body: '',
    timeoutMs: 10000,
  }).catch(() => null);
}

// Streaming 256 KiB chunk firmware push to SD root (/api/v1/fw/{begin,chunk,commit})
// Zero 171 MiB RTOS SMU heap alloc; auto-retry + 409 resume + mandatory camera SD readback CRC32 verification.
export async function wifiStreamFirmware(baseUrl, token, filename, bytes, onProgress, { chunkSize = WIFI_FW_CHUNK_MAX, retries = 3 } = {}) {
  const upperName = String(filename || '').trim().toUpperCase();
  const parsed = parseUpd(bytes, upperName);
  if (parsed.blockedSecret) throw new Error(parsed.error);
  if (!parsed.valid) throw new Error(parsed.error || '固件容器校验失败');
  if (!parsed.versionOk) {
    throw new Error(parsed.isRecoveryFile
      ? `官方盲刷卡 MC8223.UPD 版本必须为 0x0374（当前 ${parsed.fwVersion}）`
      : `自制固件版本必须 >= 0x0380（当前 ${parsed.fwVersion}）`);
  }

  const total = bytes.length;
  const fileCrcHex = hex32(crc32(bytes));
  onProgress?.(2, `POST /api/v1/fw/begin (${upperName} · ${formatBytes(total)} · CRC32=0x${fileCrcHex})`);

  await wifiFetch(baseUrl, '/api/v1/fw/begin', token, {
    method: 'POST',
    body: '',
    headers: {
      'X-Fw-Name': upperName,
      'X-Total-Size': String(total),
      'X-Expected-Crc32': `0x${fileCrcHex}`,
    },
    timeoutMs: 15000,
  });

  const t0 = performance.now();
  let offset = 0;
  let lastReportAt = 0;

  try {
    while (offset < total) {
      const end = Math.min(offset + chunkSize, total);
      const chunk = bytes.subarray(offset, end);
      const chunkCrcHex = hex32(crc32(chunk));
      let sent = false;
      let resumeOffset = -1;
      let lastErr = null;

      for (let attempt = 0; attempt <= retries; attempt++) {
        try {
          const res = await wifiFetch(baseUrl, '/api/v1/fw/chunk', token, {
            method: 'POST',
            body: chunk,
            headers: {
              'X-Offset': String(offset),
              'X-Chunk-Crc32': `0x${chunkCrcHex}`,
              'Content-Type': 'application/octet-stream',
            },
            timeoutMs: 25000,
            allowHttpStatuses: [409],
          });
          if (res.status === 200) {
            sent = true;
            break;
          }
          if (res.status === 409 && typeof res.json?.bytes_written === 'number') {
            const camOff = res.json.bytes_written;
            if (camOff === offset + chunk.length) {
              sent = true;
              break;
            }
            if (camOff >= 0 && camOff < total) {
              resumeOffset = camOff;
              break;
            }
          }
          lastErr = new Error(res.json?.error || `chunk HTTP ${res.status}`);
        } catch (err) {
          lastErr = err;
        }
        if (attempt < retries) {
          await new Promise(r => setTimeout(r, 250 * (attempt + 1)));
        }
      }

      if (resumeOffset >= 0) {
        offset = resumeOffset;
        continue;
      }
      if (!sent) {
        await wifiFwAbort(baseUrl, token);
        throw lastErr || new Error(`分块 @ 0x${offset.toString(16)} 上传失败`);
      }

      offset = end;
      const now = performance.now();
      if (offset === total || now - lastReportAt >= 350) {
        lastReportAt = now;
        const dtSec = Math.max((now - t0) / 1000, 0.001);
        const mbps = (offset / (1024 * 1024)) / dtSec;
        const pct = Math.round((offset / total) * 85);
        onProgress?.(pct, `流式写入 ${formatBytes(offset)} / ${formatBytes(total)} (${mbps.toFixed(2)} MB/s)`);
      }
    }

    onProgress?.(90, 'POST /api/v1/fw/commit · 相机端 256 KiB 分块回读校验全文件 CRC32…');
    const commitRes = await wifiFetch(baseUrl, '/api/v1/fw/commit', token, {
      method: 'POST',
      body: '',
      headers: { 'X-Expected-Crc32': `0x${fileCrcHex}` },
      timeoutMs: 120000,
    });
    const j = commitRes.json || {};
    if (!j.verified || String(j.file_crc32 || '').toLowerCase() !== fileCrcHex.toLowerCase()) {
      throw new Error(`相机回读校验未通过：expected=0x${fileCrcHex} actual=0x${j.file_crc32 || '?'}`);
    }
    onProgress?.(100, `回读校验一致 · file_crc32=0x${j.file_crc32} · body_crc32=0x${j.body_crc32}`);
    return j;
  } catch (err) {
    await wifiFwAbort(baseUrl, token);
    throw err;
  }
}

// =========================================================================
// REAL VERIFIED BINARY FETCHER (SAME-ORIGIN ./dist/ + SHA-256 + LMOD CHECK)
// =========================================================================
export class BinaryUnavailableError extends Error {
  constructor(message, { pluginId = '', reason = 'missing' } = {}) {
    super(message);
    this.name = 'BinaryUnavailableError';
    this.pluginId = pluginId;
    this.reason = reason;
  }
}

export async function fetchVerifiedStudioBinary({
  filename,
  expectedId = '',
  distPath = '',
  downloadUrl = '',
  expectedSha256 = '',
  localOverrideBytes = null,
  expectLmod = true,
} = {}) {
  const verifyCandidate = async (bytes, sourceLabel, enforceSha) => {
    const actualSha = await sha256Hex(bytes);
    if (enforceSha && expectedSha256 && actualSha !== expectedSha256.toLowerCase()) {
      throw new Error(`${filename} SHA-256 校验失败（期望 ${expectedSha256.slice(0, 12)}…，实际 ${actualSha.slice(0, 12)}…）`);
    }
    let parsed = null;
    if (expectLmod) {
      parsed = parseLmod(bytes, filename);
      if (!parsed.valid || !parsed.header.innerCrcOk) {
        throw new Error(`${filename} LMOD 二进制头或 CRC32 校验失败`);
      }
      if (expectedId && parsed.lmet?.pluginId && parsed.lmet.pluginId.toUpperCase() !== expectedId.toUpperCase()) {
        throw new Error(`${filename} 内嵌 LMET pluginId (${parsed.lmet.pluginId}) 与目标 ${expectedId} 不符`);
      }
    }
    return {
      bytes,
      source: sourceLabel,
      sha256: actualSha,
      crc32: hex32(crc32(bytes)),
      size: bytes.length,
      parsed,
    };
  };

  if (localOverrideBytes instanceof Uint8Array && localOverrideBytes.length > 0) {
    return verifyCandidate(localOverrideBytes, 'local-file', false);
  }

  const urls = [];
  if (distPath) urls.push({ url: `./${distPath.replace(/^\.?\//, '')}`, label: 'pages-dist' });
  if (downloadUrl) urls.push({ url: downloadUrl, label: 'release-url' });

  let lastErr = null;
  for (const cand of urls) {
    try {
      const resp = await fetch(cand.url, { cache: 'no-store' });
      if (!resp.ok) {
        lastErr = new Error(`HTTP ${resp.status} (${cand.url})`);
        continue;
      }
      const bytes = new Uint8Array(await resp.arrayBuffer());
      return await verifyCandidate(bytes, cand.label, Boolean(expectedSha256));
    } catch (err) {
      lastErr = err;
    }
  }

  throw new BinaryUnavailableError(
    distPath || downloadUrl
      ? `无法获取真实编译二进制 ${filename}（${lastErr?.message || '离线或未部署 dist/'}）。请联网访问 GitHub Pages 或选择本地 .LMD 文件。`
      : `${filename} 含原厂固件资产，不经由公开网页分发。请通过本地 lumen-build / Release 产物加载该 .LMD 文件后再写入。`,
    { pluginId: expectedId, reason: distPath || downloadUrl ? 'fetch-failed' : 'stock-asset-local-only' }
  );
}

// =========================================================================
// ZERO-DEPENDENCY PURE-JS PKZIP (STORE) ARCHIVE BUILDER FOR OFFLINE SD BUNDLES
// =========================================================================
export function buildZipArchive(entries) {
  // entries: [{ path: 'LUMIX/LUMEN.LMD', data: Uint8Array }]
  const now = new Date();
  const dosTime = ((now.getHours() & 0x1F) << 11) | ((now.getMinutes() & 0x3F) << 5) | ((now.getSeconds() >> 1) & 0x1F);
  const dosDate = (((Math.max(1980, now.getFullYear()) - 1980) & 0x7F) << 9) | (((now.getMonth() + 1) & 0x0F) << 5) | (now.getDate() & 0x1F);

  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const item of entries) {
    const cleanPath = String(item.path || '').replace(/^\/+/, '').replace(/\\/g, '/');
    const nameBytes = te.encode(cleanPath);
    const data = item.data instanceof Uint8Array ? item.data : te.encode(String(item.data ?? ''));
    const sum = crc32(data);

    // Local file header (30 B + name)
    const lh = new Uint8Array(30 + nameBytes.length);
    const ldv = new DataView(lh.buffer);
    ldv.setUint32(0, 0x04034B50, true);  // local file header signature
    ldv.setUint16(4, 20, true);          // version needed (2.0)
    ldv.setUint16(6, 0x0800, true);      // UTF-8 filename flag
    ldv.setUint16(8, 0, true);           // compression = STORE (0)
    ldv.setUint16(10, dosTime, true);
    ldv.setUint16(12, dosDate, true);
    ldv.setUint32(14, sum, true);
    ldv.setUint32(18, data.length, true);
    ldv.setUint32(22, data.length, true);
    ldv.setUint16(26, nameBytes.length, true);
    ldv.setUint16(28, 0, true);
    lh.set(nameBytes, 30);

    // Central directory header (46 B + name)
    const ch = new Uint8Array(46 + nameBytes.length);
    const cdv = new DataView(ch.buffer);
    cdv.setUint32(0, 0x02014B50, true);  // central file header signature
    cdv.setUint16(4, 20, true);          // version made by
    cdv.setUint16(6, 20, true);          // version needed
    cdv.setUint16(8, 0x0800, true);      // UTF-8 flag
    cdv.setUint16(10, 0, true);          // STORE
    cdv.setUint16(12, dosTime, true);
    cdv.setUint16(14, dosDate, true);
    cdv.setUint32(16, sum, true);
    cdv.setUint32(20, data.length, true);
    cdv.setUint32(24, data.length, true);
    cdv.setUint16(28, nameBytes.length, true);
    cdv.setUint16(30, 0, true);
    cdv.setUint16(32, 0, true);
    cdv.setUint16(34, 0, true);
    cdv.setUint16(36, 0, true);
    cdv.setUint32(38, 0, true);
    cdv.setUint32(42, offset, true);
    ch.set(nameBytes, 46);

    localParts.push(lh, data);
    centralParts.push(ch);
    offset += lh.length + data.length;
  }

  const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const edv = new DataView(eocd.buffer);
  edv.setUint32(0, 0x06054B50, true);
  edv.setUint16(4, 0, true);
  edv.setUint16(6, 0, true);
  edv.setUint16(8, entries.length, true);
  edv.setUint16(10, entries.length, true);
  edv.setUint32(12, centralSize, true);
  edv.setUint32(16, offset, true);
  edv.setUint16(20, 0, true);

  const totalLen = offset + centralSize + eocd.length;
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const part of localParts) { out.set(part, pos); pos += part.length; }
  for (const part of centralParts) { out.set(part, pos); pos += part.length; }
  out.set(eocd, pos);
  return out;
}

// =========================================================================
// REAL WEBUSB 04DA:2370 DUAL-BASELINE SIGNATURE UNLOCK (1:1 s5m2_sig_unlock.py)
// =========================================================================
// Hardware verified on macOS (docs/05-runtime-hw/27 & tools/recovery/s5m2_sig_unlock.py):
//   - VID 0x04DA / PID 0x2370 (enter via [Playback] + [AF-ON] power-on ~2s, then plug USB)
//   - Interface 0: Vendor Class (0xFF / 0xA0 / 0xB0) — no macOS kernel driver conflict
//   - Doorbell: Control OUT 0x40, bRequest=0x00, wValue=0, wIndex=0 (OUT) / 1 (IN)
//   - Bulk OUT EP 0x01 (endpointNumber 1), Bulk IN EP 0x81 (endpointNumber 1)
//   - Strict zero-retry discipline + dual-baseline check + single-address 0x76 whitelist
export const SVC_VID_PANASONIC = 0x04DA;
export const SVC_PID_SERVICE = 0x2370;
export const SVC_PID_NORMAL = 0x2382;
export const SVC_EEP_SIG_PHYS = 0x40F88801An;
export const SVC_EEP_SIG_INDEX = 0x07C4400D; // (0x0F88801A / 2)
export const SVC_RTOS_INSN_PHYS = 0x41D1EE8B4n;
export const SVC_RTOS_INSN_INDEX = 0x0E8F745A; // (0x1D1EE8B4 / 2)
export const SVC_RTOS_INSN_EXPECT = new Uint8Array([0xE0, 0x00, 0x00, 0x54]); // V3.7 b.eq
const SVC_WRITE_ACK_STATUSES = new Set([0x01, 0x36]);

export function svcFrameChecksum(frame) {
  let s = 0;
  for (let i = 1; i < 14; i++) s = (s + frame[i]) & 0xFF;
  return s;
}

export function buildSvcReadFrame75(index) {
  if (!Number.isInteger(index) || index < 0 || index > 0xFFFFFFFF) {
    throw new Error(`0x75 索引越界: ${index}`);
  }
  const f = new Uint8Array(16);
  const dv = new DataView(f.buffer);
  f[0] = 0x08;
  f[1] = 0x00;
  f[2] = 0xFF;
  f[3] = 0x75;
  dv.setUint32(4, index >>> 0, true);
  f[14] = svcFrameChecksum(f);
  f[15] = 0x00;
  return f;
}

export function parseSvcReadReply75(reply) {
  if (!reply || reply.length !== 16) throw new Error(`0x75 应答长度异常 (${reply?.length ?? 0} != 16)`);
  if (reply[0] !== 0x08 || reply[1] !== 0x00 || reply[2] !== 0xFF) {
    throw new Error(`0x75 应答头非法: ${hexBytes(reply, 0, 4)}`);
  }
  if (reply[3] !== 0x36) {
    throw new Error(`0x75 应答状态异常: 0x${reply[3].toString(16).padStart(2, '0')} (期望 0x36)`);
  }
  const csum = svcFrameChecksum(reply);
  if (reply[14] !== csum) {
    throw new Error(`0x75 应答校验和不符: 0x${reply[14].toString(16)} != 0x${csum.toString(16)}`);
  }
  if (reply[15] !== 0x00) {
    throw new Error(`0x75 应答终结符非 0: 0x${reply[15].toString(16)}`);
  }
  return reply[4] | (reply[5] << 8);
}

export function buildSvcWriteFrame76(index, value) {
  if (index !== SVC_EEP_SIG_INDEX) {
    throw new Error(`安全红线拦截：地址 0x${(index >>> 0).toString(16)} 不在单地址白名单 (0x${SVC_EEP_SIG_INDEX.toString(16)})`);
  }
  if (value !== 0x0000 && value !== 0x0001) {
    throw new Error(`安全红线拦截：写入值 0x${(value >>> 0).toString(16)} 非法（仅允许 0x0000 或 0x0001）`);
  }
  const f = new Uint8Array(16);
  const dv = new DataView(f.buffer);
  f[0] = 0x08;
  f[1] = 0x00;
  f[2] = 0xFF;
  f[3] = 0x76;
  dv.setUint32(4, index >>> 0, true);
  dv.setUint32(8, value >>> 0, true);
  f[14] = svcFrameChecksum(f);
  f[15] = 0x00;
  return f;
}

export function validateSvcWriteAck76(reply) {
  if (!reply || reply.length !== 16) throw new Error(`0x76 应答长度异常 (${reply?.length ?? 0} != 16)`);
  if (reply[0] !== 0x08 || reply[1] !== 0x00 || reply[2] !== 0xFF) {
    throw new Error(`0x76 应答头非法: ${hexBytes(reply, 0, 4)}`);
  }
  if (!SVC_WRITE_ACK_STATUSES.has(reply[3])) {
    throw new Error(`0x76 应答状态异常: 0x${reply[3].toString(16)} (${hexBytes(reply, 0, 16)})`);
  }
  const csum = svcFrameChecksum(reply);
  if (reply[14] !== csum) {
    throw new Error(`0x76 应答校验和不符: 0x${reply[14].toString(16)} != 0x${csum.toString(16)}`);
  }
  if (reply[15] !== 0x00) {
    throw new Error(`0x76 应答终结符非 0: 0x${reply[15].toString(16)}`);
  }
  return reply[3];
}

async function svcReadHalfStrict(link, index, delayMs, sleepFn) {
  if (delayMs > 0) await sleepFn(delayMs);
  const frame = buildSvcReadFrame75(index);
  await link.ctrl(0);
  await link.wr(frame);
  await link.ctrl(1);
  const kind = await link.rd(1, 200);
  if (kind.length !== 1 || kind[0] !== 0x08) {
    throw new Error(`0x75 响应类型字节异常: ${hexBytes(kind, 0, kind.length) || '<empty>'}`);
  }
  await link.ctrl(1);
  const reply = await link.rd(16, 400);
  return parseSvcReadReply75(reply);
}

async function svcWriteSigHalfStrict(link, value, delayMs, sleepFn) {
  const frame = buildSvcWriteFrame76(SVC_EEP_SIG_INDEX, value);
  if (delayMs > 0) await sleepFn(delayMs);
  await link.ctrl(0);
  await link.wr(frame);
  await link.ctrl(1);
  const kind = await link.rd(1, 200);
  if (kind.length !== 1 || kind[0] !== 0x08) {
    throw new Error(`0x76 响应类型字节异常: ${hexBytes(kind, 0, kind.length) || '<empty>'}`);
  }
  await link.ctrl(1);
  const reply = await link.rd(16, 400);
  validateSvcWriteAck76(reply);
  return reply;
}

export async function runSvcSigUnlockSession(link, {
  mode = 'check', // 'check' | 'unlock' | 'restore'
  delayMs = 2,
  sleepFn = (ms) => new Promise(r => setTimeout(r, ms)),
  onLog = () => {},
} = {}) {
  if (!['check', 'unlock', 'restore'].includes(mode)) {
    throw new Error(`未知服务模式操作: ${mode}`);
  }

  // Baseline 1: eep_fix + 0x1801A (0x4_0F88_801A)
  const cur = await svcReadHalfStrict(link, SVC_EEP_SIG_INDEX, delayMs, sleepFn);
  onLog(`基线 1 · 0x40F88801A (index 0x07C4400D) = 0x${cur.toString(16).padStart(4, '0').toUpperCase()}`);

  // Baseline 2: V3.7 RTOS code baseline @ 0x4_1D1E_E8B4 == e0 00 00 54 (b.eq)
  const lo = await svcReadHalfStrict(link, SVC_RTOS_INSN_INDEX, delayMs, sleepFn);
  const hi = await svcReadHalfStrict(link, SVC_RTOS_INSN_INDEX + 1, delayMs, sleepFn);
  const insn = new Uint8Array([lo & 0xFF, (lo >> 8) & 0xFF, hi & 0xFF, (hi >> 8) & 0xFF]);
  const insnHex = hexBytes(insn, 0, 4);
  const v37Match = insn.every((b, i) => b === SVC_RTOS_INSN_EXPECT[i]);
  onLog(v37Match
    ? `基线 2 · V3.7 代码位 0x41D1EE8B4 = ${insnHex} (b.eq 匹配)`
    : `基线 2 异常 · 0x41D1EE8B4 = ${insnHex}（预期 V3.7 为 e0 00 00 54）`);

  if (mode === 'check') {
    return {
      mode,
      before: cur,
      after: cur,
      v37Match,
      insnHex,
      unlocked: cur === 0x0001,
      wrote: false,
    };
  }

  if (!v37Match) {
    throw new Error(`安全拦截：V3.7 RTOS 代码位基线不符（实读 ${insnHex}，期望 e0 00 00 54），拒绝发送 0x76 写入！`);
  }
  if (cur !== 0x0000 && cur !== 0x0001) {
    throw new Error(`安全拦截：0x40F88801A 原值为异常值 0x${cur.toString(16).padStart(4, '0')}（非 0x0000/0x0001），拒绝写入！`);
  }

  const targetVal = mode === 'restore' ? 0x0000 : 0x0001;
  if (cur === targetVal) {
    onLog(`当前值已是 0x${targetVal.toString(16).padStart(4, '0').toUpperCase()}，无需重复写入`);
    return { mode, before: cur, after: cur, v37Match, insnHex, unlocked: cur === 0x0001, wrote: false };
  }

  const ack = await svcWriteSigHalfStrict(link, targetVal, delayMs, sleepFn);
  onLog(`0x76 写入 0x${targetVal.toString(16).padStart(4, '0').toUpperCase()} ACK status=0x${ack[3].toString(16).padStart(2, '0')}`);

  const after = await svcReadHalfStrict(link, SVC_EEP_SIG_INDEX, delayMs, sleepFn);
  if (after !== targetVal) {
    throw new Error(`0x75 回读不符：读到 0x${after.toString(16).padStart(4, '0')}，期望 0x${targetVal.toString(16).padStart(4, '0')}`);
  }
  onLog(`0x75 回读确认：0x40F88801A = 0x${after.toString(16).padStart(4, '0').toUpperCase()}`);
  return {
    mode,
    before: cur,
    after,
    v37Match,
    insnHex,
    unlocked: after === 0x0001,
    wrote: true,
    ackHex: hexBytes(ack, 0, 16),
  };
}

function withUsbTimeout(promise, timeoutMs, label) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} 超时 (${timeoutMs} ms)`)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => { if (timer) clearTimeout(timer); });
}

async function withWebUsbServiceLink(onLog, fn) {
  if (typeof navigator === 'undefined' || !('usb' in navigator)) {
    throw new Error('当前浏览器不支持 WebUSB API（请在 Windows / macOS / Linux 上使用 Chrome 或 Edge 桌面版）。');
  }
  const platform = detectClientPlatform();
  // Include 04DA:2382 in picker filters so we can give an explicit diagnostic if user forgot [Playback]+[AF-ON]
  const device = await navigator.usb.requestDevice({
    filters: [
      { vendorId: SVC_VID_PANASONIC, productId: SVC_PID_SERVICE },
      { vendorId: SVC_VID_PANASONIC, productId: SVC_PID_NORMAL },
    ],
  });

  if (device.productId === SVC_PID_NORMAL) {
    throw new Error(
      '检测到相机处于普通 USB 模式 (04DA:2382)，并非服务模式 (04DA:2370)！\n' +
      '请先拔掉 USB 线并关机 → 按住 [Playback] + [AF-ON] 开机约 2 秒松手 → 再插 USB 重试。'
    );
  }

  let claimed = false;
  try {
    await device.open();
    if (!device.configuration || device.configuration.configurationValue !== 1) {
      await device.selectConfiguration(1);
    }
    const iface0 = device.configuration?.interfaces?.find(x => x.interfaceNumber === 0);
    const alt0 = iface0?.alternate;
    if (alt0 && alt0.interfaceClass !== 0xFF) {
      throw new Error(`接口 0 类型为 0x${alt0.interfaceClass.toString(16)}（期望 Vendor Class 0xFF），已中止以防误连非服务模式设备`);
    }
    await device.claimInterface(0);
    claimed = true;
    onLog?.(`已连接 WebUSB 服务模式：${device.productName || 'Panasonic LUMIX'} (04DA:2370 · Vendor Class 0xFF)`);

    const link = {
      async ctrl(idx) {
        const res = await withUsbTimeout(
          device.controlTransferOut({
            requestType: 'vendor',
            recipient: 'device',
            request: 0x00,
            value: 0,
            index: idx,
          }),
          2000,
          `USB ctrl(${idx})`
        );
        if (res.status !== 'ok') throw new Error(`USB ctrl(${idx}) 状态异常: ${res.status}`);
      },
      async wr(data) {
        const res = await withUsbTimeout(device.transferOut(1, data), 1200, 'USB bulk OUT (0x01)');
        if (res.status !== 'ok' || res.bytesWritten !== data.length) {
          throw new Error(`USB OUT 失败: status=${res.status}, written=${res.bytesWritten}/${data.length}`);
        }
      },
      async rd(n, timeoutMs = 400) {
        const res = await withUsbTimeout(device.transferIn(1, n), timeoutMs, 'USB bulk IN (0x81)');
        if (res.status !== 'ok' || !res.data) {
          throw new Error(`USB IN 失败: status=${res.status}`);
        }
        return new Uint8Array(res.data.buffer, res.data.byteOffset, res.data.byteLength);
      },
      async drain() {
        for (let i = 0; i < 6; i++) {
          try {
            await this.ctrl(1);
            await this.rd(512, 100);
          } catch {
            break;
          }
        }
      },
    };

    await link.drain();
    return await fn(link);
  } catch (err) {
    if (err.name === 'SecurityError' || err.name === 'NetworkError' || /Access denied|Unable to claim|LIBUSB_ERROR_ACCESS/i.test(err.message || '')) {
      if (platform === 'windows') {
        throw new Error(
          `Windows 无法独占打开 04DA:2370（${err.message}）。\n` +
          '请先下载下方「Windows WinUSB 驱动包」运行「双击一键配置WinUSB驱动.bat」，为 04DA:2370 绑定 WinUSB 并写入 DeviceInterfaceGUIDs 后拔插 USB 重试。'
        );
      }
      if (platform === 'linux') {
        throw new Error(`Linux USB 访问被拒绝（${err.message}）。请下载下方 99-lumen-s5m2.rules 安装到 /etc/udev/rules.d/ 后重新插拔。`);
      }
      throw new Error(`无法占用 04DA:2370 接口（${err.message}）。请确认没有其他 Python/libusb 工具占用相机，并重新插拔 USB。`);
    }
    throw err;
  } finally {
    if (claimed) {
      try { await device.releaseInterface(0); } catch {}
    }
    try { await device.close(); } catch {}
  }
}

export async function runWebUsbSigUnlock({ mode = 'check', onLog = () => {} } = {}) {
  return withWebUsbServiceLink(onLog, (link) => runSvcSigUnlockSession(link, { mode, delayMs: 2, onLog }));
}

// Offline 1:1 protocol self-test (mirrors `tools/recovery/s5m2_sig_unlock.py --selftest`)
export async function runSvcSigUnlockSelftest(onLog = () => {}) {
  const mkMock = (memInit) => {
    const mem = new Map(Object.entries(memInit).map(([k, v]) => [Number(k), v]));
    const q = [];
    const writes = [];
    return {
      mem,
      writes,
      async ctrl() {},
      async wr(frame) {
        const dv = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
        const op = frame[3];
        const idx = dv.getUint32(4, true);
        if (op === 0x75) {
          const val = mem.get(idx) ?? 0;
          const rep = new Uint8Array(16);
          rep.set([0x08, 0x00, 0xFF, 0x36]);
          new DataView(rep.buffer).setUint16(4, val, true);
          rep[14] = svcFrameChecksum(rep);
          q.push(new Uint8Array([0x08]), rep);
        } else if (op === 0x76) {
          const val = dv.getUint32(8, true) & 0xFFFF;
          mem.set(idx, val);
          writes.push([idx, val]);
          const rep = new Uint8Array(16);
          rep.set([0x08, 0x00, 0xFF, 0x01]);
          rep[14] = svcFrameChecksum(rep);
          q.push(new Uint8Array([0x08]), rep);
        }
      },
      async rd(n) { return q.shift().subarray(0, n); },
    };
  };

  const lo = SVC_RTOS_INSN_EXPECT[0] | (SVC_RTOS_INSN_EXPECT[1] << 8);
  const hi = SVC_RTOS_INSN_EXPECT[2] | (SVC_RTOS_INSN_EXPECT[3] << 8);
  const noop = async () => {};

  onLog('[自检 1/4] 模拟 V3.7 正常跳签 (0x0000 -> 0x0001 -> 回读 -> 恢复 0x0000)…');
  const m1 = mkMock({ [SVC_EEP_SIG_INDEX]: 0x0000, [SVC_RTOS_INSN_INDEX]: lo, [SVC_RTOS_INSN_INDEX + 1]: hi });
  const r1 = await runSvcSigUnlockSession(m1, { mode: 'unlock', delayMs: 0, sleepFn: noop });
  const r2 = await runSvcSigUnlockSession(m1, { mode: 'restore', delayMs: 0, sleepFn: noop });
  if (r1.after !== 1 || r2.after !== 0 || m1.writes.length !== 2) throw new Error('正常跳签/恢复自检失败');
  onLog('  [OK] 0x76 帧校验和、ACK 验证与 0x75 回读闭环全部通过');

  onLog('[自检 2/4] 异常原值拦截 (0x40F88801A = 0xBEEF，须零写入拦截)…');
  const m2 = mkMock({ [SVC_EEP_SIG_INDEX]: 0xBEEF, [SVC_RTOS_INSN_INDEX]: lo, [SVC_RTOS_INSN_INDEX + 1]: hi });
  let blocked2 = false;
  try { await runSvcSigUnlockSession(m2, { mode: 'unlock', delayMs: 0, sleepFn: noop }); } catch { blocked2 = true; }
  if (!blocked2 || m2.writes.length !== 0) throw new Error('异常原值拦截自检失败');
  onLog('  [OK] 已拦截异常原值，0x76 写入次数 = 0');

  onLog('[自检 3/4] 跨固件版本拦截 (0x41D1EE8B4 != b.eq，须零写入拦截)…');
  const m3 = mkMock({ [SVC_EEP_SIG_INDEX]: 0x0000, [SVC_RTOS_INSN_INDEX]: 0x1234, [SVC_RTOS_INSN_INDEX + 1]: 0x5678 });
  let blocked3 = false;
  try { await runSvcSigUnlockSession(m3, { mode: 'unlock', delayMs: 0, sleepFn: noop }); } catch { blocked3 = true; }
  if (!blocked3 || m3.writes.length !== 0) throw new Error('V3.7 基线拦截自检失败');
  onLog('  [OK] 已拦截非 V3.7 固件，0x76 写入次数 = 0');

  onLog('[自检 4/4] 非白名单地址拦截 (拒绝向 0x07C4400E 构造 0x76 帧)…');
  let blocked4 = false;
  try { buildSvcWriteFrame76(SVC_EEP_SIG_INDEX + 1, 1); } catch { blocked4 = true; }
  if (!blocked4) throw new Error('单地址白名单自检失败');
  onLog('  [OK] 单地址白名单硬门控正常 · 全部 4/4 协议自检 PASS');

  return { ok: true, passed: 4, total: 4 };
}

// =========================================================================
// WINDOWS WINUSB / CDC DRIVER KIT & LINUX UDEV PACKAGER
// =========================================================================
export const ZADIG_OFFICIAL_URL = 'https://github.com/pbatard/libwdi/releases/download/v1.5.1/zadig-2.9.exe';
export const ZADIG_HOMEPAGE_URL = 'https://zadig.akeo.ie/';

export const DRIVER_KIT_MANIFEST = [
  { src: 'drivers/README-驱动安装说明.txt',             zipPath: 'Lumen-S5M2-WinUSB-Driver/README-驱动安装说明.txt',             crlf: true,  bom: false },
  { src: 'drivers/windows/双击一键配置WinUSB驱动.bat',  zipPath: 'Lumen-S5M2-WinUSB-Driver/windows/双击一键配置WinUSB驱动.bat',  crlf: true,  bom: false },
  { src: 'drivers/windows/检查USB驱动状态.bat',          zipPath: 'Lumen-S5M2-WinUSB-Driver/windows/检查USB驱动状态.bat',          crlf: true,  bom: false },
  { src: 'drivers/windows/卸载恢复默认驱动.bat',         zipPath: 'Lumen-S5M2-WinUSB-Driver/windows/卸载恢复默认驱动.bat',         crlf: true,  bom: false },
  { src: 'drivers/windows/Install-Lumen-WinUSB.ps1',    zipPath: 'Lumen-S5M2-WinUSB-Driver/windows/Install-Lumen-WinUSB.ps1',    crlf: true,  bom: true  },
  { src: 'drivers/windows/Uninstall-Lumen-WinUSB.ps1',  zipPath: 'Lumen-S5M2-WinUSB-Driver/windows/Uninstall-Lumen-WinUSB.ps1',  crlf: true,  bom: true  },
  { src: 'drivers/windows/lumen_s5m2_winusb.inf',       zipPath: 'Lumen-S5M2-WinUSB-Driver/windows/lumen_s5m2_winusb.inf',       crlf: true,  bom: false },
  { src: 'drivers/windows/lumen_s5m2_cdc.inf',          zipPath: 'Lumen-S5M2-WinUSB-Driver/windows/lumen_s5m2_cdc.inf',          crlf: true,  bom: false },
  { src: 'drivers/linux/99-lumen-s5m2.rules',           zipPath: 'Lumen-S5M2-WinUSB-Driver/linux/99-lumen-s5m2.rules',           crlf: false, bom: false },
];

export function normalizeDriverTextBytes(text, { crlf = false, bom = false } = {}) {
  const clean = String(text || '').replace(/^\uFEFF/, '');
  const normalized = crlf ? clean.replace(/\r?\n/g, '\r\n') : clean.replace(/\r\n/g, '\n');
  const body = te.encode(normalized);
  if (!bom) return body;
  const out = new Uint8Array(3 + body.length);
  out[0] = 0xEF; out[1] = 0xBB; out[2] = 0xBF;
  out.set(body, 3);
  return out;
}

export async function buildDriverKitZip({ fetchText } = {}) {
  const loader = fetchText || (async (relPath) => {
    const resp = await fetch(`./${relPath}`, { cache: 'no-store' });
    if (!resp.ok) throw new Error(`拉取驱动文件失败 HTTP ${resp.status}: ${relPath}`);
    return resp.text();
  });
  const entries = [];
  for (const item of DRIVER_KIT_MANIFEST) {
    const txt = await loader(item.src);
    entries.push({
      path: item.zipPath,
      data: normalizeDriverTextBytes(txt, { crlf: item.crlf, bom: item.bom }),
    });
  }
  return buildZipArchive(entries);
}

// =========================================================================
// CALIBRATION DATA (EEPROM) BACKUP ENGINE
//   1. Hardware-verified 0x75 strict read-only DRAM windows (docs/67 & tools/probes/eeprom_dump.sh)
//   2. Camera ROM BACKUP (DSC->SD) S5M2*.TXT parser & verifier (docs/40 & tools/re/eeprom_parse.py)
//   3. Browser localStorage first-flash & calibration backup state tracker
// =========================================================================
export const CALIBRATION_WINDOWS = [
  {
    id: 'adj',
    area: 'ADJUST',
    name: 'ADJUST 出厂校准区',
    filename: 'eeprom_adj.bin',
    physHex: '0x4_0F850000',
    startIndex: 0x07C28000,
    halfwords: 65536,
    bytes: 131072,
    defaultOn: true,
    desc: '传感器、白平衡、对焦出厂校准常数与机身序列号（核心必保，128 KB）',
  },
  {
    id: 'fix',
    area: 'FIX',
    name: 'FIX 固定参数区',
    filename: 'eeprom_fix.bin',
    physHex: '0x4_0F870000',
    startIndex: 0x07C38000,
    halfwords: 65536,
    bytes: 131072,
    defaultOn: true,
    desc: '机身固定参数表与升级验签策略位 (+0x1801A)（核心必保，128 KB）',
  },
  {
    id: 'ow',
    area: 'OW',
    name: 'OW 用户设置区',
    filename: 'eeprom_ow.bin',
    physHex: '0x4_0F810000',
    startIndex: 0x07C08000,
    halfwords: 65536,
    bytes: 131072,
    defaultOn: false,
    desc: '用户自定义设置、照片格调与持久化参数（128 KB）',
  },
  {
    id: 'temp',
    area: 'TEMP',
    name: 'TEMP 临时校准窗',
    filename: 'eeprom_temp.bin',
    physHex: '0x4_15D5A1B0',
    startIndex: 0x0AEAD0D8,
    halfwords: 4096,
    bytes: 8192,
    defaultOn: false,
    desc: '运行期临时校准数据窗口（8 KB）',
  },
];

// Parse Panasonic ROM BACKUP (DSC->SD) EEPROM hex text (S5M2A/F/U/K/X.TXT & S1m2*.TXT)
export function parseRomBackupTxt(text, filename = 'S5M2A.TXT') {
  const src = String(text || '');
  if (!src.includes('EEPROM DATA INFORMATION')) {
    return { valid: false, filename, error: `${filename} 缺少 EEPROM DATA INFORMATION 标识头` };
  }
  const hdr = {};
  const out = [];
  let rowCount = 0;
  let tokenWidth = 2;

  for (const rawLine of src.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('#@')) {
      const m = line.match(/^#@(\d+):([^:]*):\s*([^:]+?)\s*:\s*(.*)$/);
      if (m) hdr[m[3].trim().toUpperCase()] = m[4].trim();
      continue;
    }
    const hm = line.match(/^H([0-9a-fA-F]+)\s+(.*)$/);
    if (!hm) continue;
    rowCount++;
    const tokens = hm[2].trim().replace(/,\s*$/, '').split(',');
    for (const rawTok of tokens) {
      const tok = rawTok.trim();
      if (!tok) continue;
      if (!/^[0-9a-fA-F]{1,4}$/.test(tok)) {
        return { valid: false, filename, error: `${filename} 含非法十六进制数据: ${tok}` };
      }
      const val = parseInt(tok, 16);
      if (tok.length > 2) {
        tokenWidth = 4;
        out.push((val >> 8) & 0xFF, val & 0xFF);
      } else {
        out.push(val & 0xFF);
      }
    }
  }

  if (!out.length) {
    return { valid: false, filename, error: `${filename} 未解析到任何 EEPROM 数据行` };
  }

  const bytes = new Uint8Array(out);
  let nonZero = 0;
  for (let i = 0; i < bytes.length; i++) if (bytes[i] !== 0) nonZero++;

  const areaRaw = hdr['AREA'] || filename.replace(/\.TXT$/i, '').toUpperCase();
  const areaNorm = areaRaw.replace(/\s+ONLY$/i, '').replace(/\s+/g, '_').toUpperCase();
  const sizeDeclRaw = hdr['DATA  SIZE'] || hdr['DATA SIZE'] || '';
  const sizeMatch = sizeDeclRaw.match(/0x([0-9a-fA-F]+)/i);
  const declaredSize = sizeMatch ? parseInt(sizeMatch[1], 16) : null;
  const sizeOk = declaredSize === null
    ? true
    : (bytes.length === declaredSize || bytes.length === declaredSize * 2);

  return {
    valid: true,
    filename: String(filename),
    area: areaNorm,
    areaRaw,
    type: hdr['TYPE'] || 'ROM',
    startAddress: hdr['START ADDRESS'] || '—',
    declaredSize,
    sizeOk,
    tokenWidth,
    rowCount,
    size: bytes.length,
    nonZero,
    nonZeroPct: Number(((nonZero / bytes.length) * 100).toFixed(2)),
    crc32: hex32(crc32(bytes)),
    bytes,
    rawText: src,
  };
}

// Strictly read-only 0x75 calibration dump session with V3.7 baseline guard + resumable progress
export async function runCalibrationDumpSession(link, {
  regionIds = ['adj', 'fix'],
  resumeMap = new Map(), // regionId -> { bytes: Uint8Array, doneHalfwords: number }
  delayMs = 2,
  sleepFn = (ms) => new Promise(r => setTimeout(r, ms)),
  signal = null,
  onLog = () => {},
  onProgress = () => {},
} = {}) {
  const selected = CALIBRATION_WINDOWS.filter(w => regionIds.includes(w.id));
  if (!selected.length) throw new Error('请至少选择一个要备份的校准区域');

  // Mandatory V3.7 RTOS code baseline verification before reading any DRAM window
  const lo = await svcReadHalfStrict(link, SVC_RTOS_INSN_INDEX, delayMs, sleepFn);
  const hi = await svcReadHalfStrict(link, SVC_RTOS_INSN_INDEX + 1, delayMs, sleepFn);
  const insn = new Uint8Array([lo & 0xFF, (lo >> 8) & 0xFF, hi & 0xFF, (hi >> 8) & 0xFF]);
  const insnHex = hexBytes(insn, 0, 4);
  if (!insn.every((b, i) => b === SVC_RTOS_INSN_EXPECT[i])) {
    throw new Error(`安全拦截：V3.7 代码位基线不符（实读 ${insnHex}，预期 e0 00 00 54），拒绝盲读其他固件版本的 DRAM 窗口`);
  }
  onLog(`V3.7 基线校验通过 (0x41D1EE8B4 = ${insnHex}) · 严格只读 0x75 模式（零写入）`);

  const totalHalfwords = selected.reduce((s, w) => s + w.halfwords, 0);
  let completedHalfwordsBefore = 0;
  for (const w of selected) {
    const prev = resumeMap.get(w.id);
    if (prev) completedHalfwordsBefore += Math.min(prev.doneHalfwords || 0, w.halfwords);
  }

  const results = [];
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  let sessionReadHalfwords = 0;

  for (const win of selected) {
    const prev = resumeMap.get(win.id);
    const buf = (prev?.bytes instanceof Uint8Array && prev.bytes.length === win.bytes)
      ? prev.bytes
      : new Uint8Array(win.bytes);
    let done = Math.min(prev?.doneHalfwords || 0, win.halfwords);

    if (done === win.halfwords) {
      onLog(`[已缓存] ${win.name} (${formatBytes(win.bytes)}) 已完成，跳过重复读取`);
    } else {
      onLog(`开始只读 ${win.name} @ ${win.physHex} (${done > 0 ? `从第 ${done}/${win.halfwords} 半字续读` : `${win.halfwords} 半字 = ${formatBytes(win.bytes)}`})…`);
      let lastReport = 0;
      for (let i = done; i < win.halfwords; i++) {
        if (signal?.aborted) {
          resumeMap.set(win.id, { bytes: buf, doneHalfwords: i });
          const err = new Error(`用户已暂停备份（已保存 ${win.name} 断点 ${formatBytes(i * 2)} / ${formatBytes(win.bytes)}）`);
          err.aborted = true;
          err.pausedRegion = win.id;
          err.doneHalfwords = i;
          throw err;
        }
        let val;
        try {
          val = await svcReadHalfStrict(link, (win.startIndex + i) >>> 0, delayMs, sleepFn);
        } catch (readErr) {
          resumeMap.set(win.id, { bytes: buf, doneHalfwords: i });
          const e = new Error(
            `${win.name} 在 ${formatBytes(i * 2)} / ${formatBytes(win.bytes)} 处中断：${readErr.message}。` +
            '已保留断点缓冲；请重新插拔 USB 数据线后点击「从断点继续读取」（不会丢失已读进度）。'
          );
          e.resumable = true;
          e.pausedRegion = win.id;
          e.doneHalfwords = i;
          throw e;
        }
        buf[i * 2] = val & 0xFF;
        buf[i * 2 + 1] = (val >> 8) & 0xFF;
        sessionReadHalfwords++;

        if ((i & 0x3F) === 0x3F || i === win.halfwords - 1) {
          resumeMap.set(win.id, { bytes: buf, doneHalfwords: i + 1 });
          const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
          if (i === win.halfwords - 1 || now - lastReport >= 250) {
            lastReport = now;
            const globalDone = completedHalfwordsBefore + sessionReadHalfwords;
            const dtSec = Math.max((now - t0) / 1000, 0.001);
            const bps = (sessionReadHalfwords * 2) / dtSec;
            const remBytes = Math.max(0, (totalHalfwords - globalDone) * 2);
            const etaSec = bps > 1 ? Math.round(remBytes / bps) : 0;
            onProgress({
              regionId: win.id,
              regionName: win.name,
              regionDoneBytes: (i + 1) * 2,
              regionTotalBytes: win.bytes,
              globalDoneBytes: globalDone * 2,
              globalTotalBytes: totalHalfwords * 2,
              pct: Math.min(100, Math.round((globalDone / totalHalfwords) * 100)),
              bps,
              etaSec,
            });
          }
        }
      }
      onLog(`[OK] ${win.name} 读取完毕 (${formatBytes(win.bytes)} · CRC32=0x${hex32(crc32(buf))})`);
    }

    let nonZero = 0;
    for (let k = 0; k < buf.length; k++) if (buf[k] !== 0) nonZero++;
    results.push({
      id: win.id,
      area: win.area,
      name: win.name,
      filename: win.filename,
      physHex: win.physHex,
      size: buf.length,
      nonZero,
      nonZeroPct: Number(((nonZero / buf.length) * 100).toFixed(2)),
      crc32: hex32(crc32(buf)),
      sha256: await sha256Hex(buf),
      bytes: buf,
    });
  }

  return { ok: true, insnHex, regions: results };
}

export async function runWebUsbCalibrationDump(opts = {}) {
  return withWebUsbServiceLink(opts.onLog, (link) => runCalibrationDumpSession(link, { ...opts, delayMs: 2 }));
}

// Scheme 1: Extract the 16-byte S5M2 V3.7 AES-5 key directly from the user's own camera DRAM
// via strictly read-only 0x75 (PA 0x4_0F9E6B90 = 0x07CF35C8, verified on V3.7 05_program.bin).
// Enforces V3.7 RTOS code baseline + trailing 1.0f sentinel + public SHA-256 verification.
// NEVER logs, displays, uploads, or persists plaintext key bytes.
export const SVC_KEY_S5M2_V37_INDEX = 0x07CF35C8;      // PA 0x4_0F9E6B90
export const SVC_KEY_S5M2_SENTINEL_INDEX = 0x07CF35D0; // PA 0x4_0F9E6BA0 = 01 00 00 00 00 00 80 3f
const SVC_KEY_S5M2_SENTINEL = new Uint8Array([0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x80, 0x3F]);
export const SVC_KEY_S5M2_SHA256 = '6a813558a40be762e944b72e86bacc1aab51c8260068d04b8f3cfc20c1849d92';

export async function extractS5m2KeyFromLink(link, {
  delayMs = 2,
  sleepFn = (ms) => new Promise(r => setTimeout(r, ms)),
  expectedSha256 = SVC_KEY_S5M2_SHA256,
  onLog = () => {},
} = {}) {
  // 1) Verify V3.7 RTOS code baseline (0x41D1EE8B4 == e0 00 00 54)
  const lo = await svcReadHalfStrict(link, SVC_RTOS_INSN_INDEX, delayMs, sleepFn);
  const hi = await svcReadHalfStrict(link, SVC_RTOS_INSN_INDEX + 1, delayMs, sleepFn);
  const insn = new Uint8Array([lo & 0xFF, (lo >> 8) & 0xFF, hi & 0xFF, (hi >> 8) & 0xFF]);
  const insnHex = hexBytes(insn, 0, 4);
  if (!insn.every((b, i) => b === SVC_RTOS_INSN_EXPECT[i])) {
    throw new Error(`安全拦截：相机固件不是 S5M2 V3.7（代码基线实读 ${insnHex}，预期 V3.7 为 e0 00 00 54），拒绝读取密钥窗口`);
  }
  onLog(`V3.7 代码基线核验通过 (0x41D1EE8B4 = ${insnHex})`);

  // 2) Verify non-secret trailing 1.0f sentinel at 0x40F9E6BA0..+7
  const sent = new Uint8Array(8);
  for (let i = 0; i < 4; i++) {
    const w = await svcReadHalfStrict(link, SVC_KEY_S5M2_SENTINEL_INDEX + i, delayMs, sleepFn);
    sent[i * 2] = w & 0xFF;
    sent[i * 2 + 1] = (w >> 8) & 0xFF;
  }
  if (!sent.every((b, i) => b === SVC_KEY_S5M2_SENTINEL[i])) {
    throw new Error(`安全拦截：0x40F9E6BA0 结构哨兵不匹配 V3.7（实读 ${hexBytes(sent, 0, 8)}），已中止读取`);
  }

  // 3) Read 8 halfwords (16 bytes) at 0x40F9E6B90 strictly read-only
  const keyBytes = new Uint8Array(16);
  for (let i = 0; i < 8; i++) {
    const w = await svcReadHalfStrict(link, SVC_KEY_S5M2_V37_INDEX + i, delayMs, sleepFn);
    keyBytes[i * 2] = w & 0xFF;
    keyBytes[i * 2 + 1] = (w >> 8) & 0xFF;
  }
  const sha = await sha256Hex(keyBytes);
  if (sha !== expectedSha256.toLowerCase()) {
    keyBytes.fill(0);
    throw new Error(`读取到的 16 字节摘要不匹配 S5M2 V3.7（实算 ${sha.slice(0, 12)}…），已立即清零内存`);
  }
  onLog(`已从本机 DRAM 0x40F9E6B90 只读提取 16 B 密钥（SHA-256=${sha.slice(0, 12)}… · 仅驻留内存，不落盘不显示明文）`);
  return { ok: true, keyBytes, sha256: sha, source: 'webusb-camera' };
}

export async function runWebUsbExtractS5m2Key({ onLog = () => {} } = {}) {
  return withWebUsbServiceLink(onLog, (link) => extractS5m2KeyFromLink(link, { delayMs: 2, onLog }));
}

// Package WebUSB EEPROM dumps or ROM BACKUP TXT files into a verifiable offline ZIP archive
export async function buildCalibrationBackupZip({
  source = 'rom-backup', // 'webusb-0x75' | 'rom-backup-sd' | 'rom-backup-files'
  regions = [],          // [{ area, filename, bytes, physHex?, crc32?, sha256?, nonZero?, nonZeroPct? }]
  rawTxtFiles = [],      // [{ filename, rawText }]
} = {}) {
  if (!regions.length && !rawTxtFiles.length) {
    throw new Error('没有可打包的校准数据文件');
  }
  const entries = [];
  const manifestFiles = [];
  const shaLines = [];

  for (const r of rawTxtFiles) {
    const rawBytes = te.encode(r.rawText);
    const sha = await sha256Hex(rawBytes);
    const c = hex32(crc32(rawBytes));
    const p = `raw/${r.filename}`;
    entries.push({ path: p, data: rawBytes });
    shaLines.push(`${sha}  ${p}`);
    manifestFiles.push({ path: p, kind: 'rom-backup-txt', size: rawBytes.length, crc32: c, sha256: sha });
  }

  for (const reg of regions) {
    const sha = reg.sha256 || await sha256Hex(reg.bytes);
    const c = reg.crc32 || hex32(crc32(reg.bytes));
    const fname = reg.filename || `eeprom_${String(reg.area || 'data').toLowerCase()}.bin`;
    const p = `bin/${fname}`;
    entries.push({ path: p, data: reg.bytes });
    shaLines.push(`${sha}  ${p}`);
    manifestFiles.push({
      path: p,
      kind: 'eeprom-bin',
      area: reg.area || 'UNKNOWN',
      phys: reg.physHex || null,
      size: reg.bytes.length,
      non_zero_bytes: reg.nonZero ?? null,
      non_zero_pct: reg.nonZeroPct ?? null,
      crc32: c,
      sha256: sha,
    });
  }

  const nowIso = new Date().toISOString();
  const manifest = {
    schema: 'lumen-calibration-backup-v1',
    created_at: nowIso,
    camera_family: 'Panasonic LUMIX DC-S5M2 (MC8223)',
    source,
    privacy_warning: 'CONTAINS UNIQUE CAMERA SERIAL NUMBER AND FACTORY CALIBRATION DATA. DO NOT UPLOAD OR SHARE PUBLICLY.',
    files: manifestFiles,
  };
  const readmeTxt = [
    'Lumen Studio · LUMIX S5M2 出厂校准数据 (EEPROM) 离线备份包',
    '================================================================',
    `备份时间: ${nowIso}`,
    `备份方式: ${source}`,
    '',
    '【重要隐私与安全提醒】',
    '1. 本备份包包含该台相机唯一的机身序列号、传感器坏点表与出厂校准常数，',
    '   请离线妥善保管（建议双份异地备份），严禁上传至公开仓库、网盘或论坛！',
    '2. raw/*.TXT 为机身 ROM BACKUP (DSC->SD) 原样文本，bin/*.bin 为校验解析后的原始镜像。',
    '3. 可使用 SHA256SUMS.txt 随时校验备份文件完整性。',
    '',
  ].join('\r\n');

  entries.push({ path: 'MANIFEST.json', data: te.encode(JSON.stringify(manifest, null, 2) + '\n') });
  entries.push({ path: 'SHA256SUMS.txt', data: te.encode(shaLines.join('\n') + '\n') });
  entries.push({ path: 'README-校准备份说明.txt', data: te.encode(readmeTxt) });

  return {
    zipBytes: buildZipArchive(entries),
    manifest,
    sha256Summary: shaLines[0]?.slice(0, 16) || '',
    areas: Array.from(new Set(regions.map(r => r.area).filter(Boolean))),
  };
}

// =========================================================================
// BROWSER LOCAL SAFETY & FIRST-FLASH RECORD (localStorage)
// =========================================================================
export const SAFETY_STORAGE_KEY = 'lumen.studio.safety.v1';

export function defaultSafetyState() {
  return {
    hasFlashedBefore: false,
    firstFlashAt: null,
    lastFlashAt: null,
    flashCount: 0,
    flashHistory: [],
    calibrationBackup: {
      completed: false,
      method: null,
      backedUpAt: null,
      areas: [],
      sha256Summary: '',
    },
    riskAcknowledgedAt: null,
  };
}

function resolveStorage(storage) {
  if (storage) return storage;
  if (typeof localStorage !== 'undefined') return localStorage;
  return null;
}

export function loadSafetyState(storage) {
  const base = defaultSafetyState();
  const st = resolveStorage(storage);
  if (!st) return base;
  try {
    const raw = st.getItem(SAFETY_STORAGE_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return base;
    return {
      ...base,
      ...parsed,
      hasFlashedBefore: Boolean(parsed.hasFlashedBefore),
      flashCount: Number(parsed.flashCount || 0),
      flashHistory: Array.isArray(parsed.flashHistory) ? parsed.flashHistory.slice(0, 10) : [],
      calibrationBackup: {
        ...base.calibrationBackup,
        ...(parsed.calibrationBackup && typeof parsed.calibrationBackup === 'object' ? parsed.calibrationBackup : {}),
        completed: Boolean(parsed.calibrationBackup?.completed),
        areas: Array.isArray(parsed.calibrationBackup?.areas) ? parsed.calibrationBackup.areas : [],
      },
    };
  } catch {
    return base;
  }
}

export function saveSafetyState(nextState, storage) {
  const st = resolveStorage(storage);
  if (!st) return nextState;
  try {
    st.setItem(SAFETY_STORAGE_KEY, JSON.stringify(nextState));
  } catch {}
  return nextState;
}

export function recordCalibrationBackup({ method, areas = [], sha256Summary = '' }, storage) {
  const cur = loadSafetyState(storage);
  const now = new Date().toISOString();
  cur.calibrationBackup = {
    completed: true,
    method: method || 'unknown',
    backedUpAt: now,
    areas: Array.from(new Set(areas)),
    sha256Summary: String(sha256Summary || ''),
  };
  return saveSafetyState(cur, storage);
}

export function recordFlashEvent({ action = 'firmware-write', target = '' }, storage) {
  const cur = loadSafetyState(storage);
  const now = new Date().toISOString();
  cur.hasFlashedBefore = true;
  if (!cur.firstFlashAt) cur.firstFlashAt = now;
  cur.lastFlashAt = now;
  cur.flashCount = (cur.flashCount || 0) + 1;
  cur.riskAcknowledgedAt = cur.riskAcknowledgedAt || now;
  cur.flashHistory = [
    { at: now, action, target },
    ...(cur.flashHistory || []),
  ].slice(0, 10);
  return saveSafetyState(cur, storage);
}

export function resetFirstFlashPrompt({ clearBackup = false } = {}, storage) {
  const cur = loadSafetyState(storage);
  cur.hasFlashedBefore = false;
  cur.firstFlashAt = null;
  cur.lastFlashAt = null;
  cur.flashCount = 0;
  cur.flashHistory = [];
  if (clearBackup) {
    cur.calibrationBackup = defaultSafetyState().calibrationBackup;
  }
  return saveSafetyState(cur, storage);
}

// =========================================================================
// CLEAN-BODY (STOCK S5M2) 6-STEP ONBOARDING WIZARD STATE & EVALUATOR
// =========================================================================
export const WIZARD_STORAGE_KEY = 'lumen.studio.wizard.v1';

export const CLEAN_BODY_STEPS = [
  { id: 'prep',   num: 1, short: '核对 V3.7',   title: '核对原厂 V3.7 与准备条件' },
  { id: 'backup', num: 2, short: '备份校准',    title: '备份机身出厂校准数据 (EEPROM)' },
  { id: 'build',  num: 3, short: '生成底座',    title: '构建或导入 V3.80 底座固件' },
  { id: 'write',  num: 4, short: '固件写卡',    title: '将 S5M2_V38.BIN 写入 SD 卡根目录' },
  { id: 'flash',  num: 5, short: '跳签刷机',    title: 'USB 跳签并机内刷入 V3.80 底座' },
  { id: 'deploy', num: 6, short: '装插件启航',  title: '部署 SD 运行时与机内绑定 Lumen 菜单' },
];

export function defaultWizardState() {
  return {
    version: 1,
    activeStep: 0,
    dismissedLanding: false,
    alreadyHasBase: false,
    prepV37Checked: false,
    prepGearChecked: false,
    prepRiskChecked: false,
    backupSkipped: false,
    firmwareCopiedManual: false,
    cameraFlashedV38: false,
    sdRuntimeDeployed: false,
    completedAt: null,
  };
}

export function loadWizardState(storage) {
  const base = defaultWizardState();
  const st = resolveStorage(storage);
  if (!st) return base;
  try {
    const raw = st.getItem(WIZARD_STORAGE_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return base;
    const step = Number.isInteger(parsed.activeStep)
      ? Math.max(0, Math.min(CLEAN_BODY_STEPS.length - 1, parsed.activeStep))
      : 0;
    return {
      ...base,
      ...parsed,
      activeStep: step,
      dismissedLanding: Boolean(parsed.dismissedLanding),
      alreadyHasBase: Boolean(parsed.alreadyHasBase),
      prepV37Checked: Boolean(parsed.prepV37Checked),
      prepGearChecked: Boolean(parsed.prepGearChecked),
      prepRiskChecked: Boolean(parsed.prepRiskChecked),
      backupSkipped: Boolean(parsed.backupSkipped),
      firmwareCopiedManual: Boolean(parsed.firmwareCopiedManual),
      cameraFlashedV38: Boolean(parsed.cameraFlashedV38),
      sdRuntimeDeployed: Boolean(parsed.sdRuntimeDeployed),
      completedAt: parsed.completedAt ? String(parsed.completedAt) : null,
    };
  } catch {
    return base;
  }
}

export function saveWizardState(nextState, storage) {
  const st = resolveStorage(storage);
  if (!st) return nextState;
  try {
    st.setItem(WIZARD_STORAGE_KEY, JSON.stringify(nextState));
  } catch {}
  return nextState;
}

export function resetWizardState(storage) {
  return saveWizardState(defaultWizardState(), storage);
}

export function evaluateCleanBodyProgress(wizardState, ctx = {}) {
  const w = { ...defaultWizardState(), ...(wizardState || {}) };
  const calBackedUp = Boolean(ctx.calBackedUp);
  const firmwareReady = Boolean(ctx.firmwareReady);
  const firmwareOnRealSd = Boolean(ctx.firmwareOnRealSd);
  const usbUnlocked = Boolean(ctx.usbUnlocked);
  const coreOnRealSd = Boolean(ctx.coreOnRealSd);

  const step1Done = Boolean(w.prepV37Checked && w.prepGearChecked && w.prepRiskChecked);
  const step2Done = Boolean(calBackedUp || w.backupSkipped);
  const step3Done = Boolean(firmwareReady || firmwareOnRealSd || w.firmwareCopiedManual || w.cameraFlashedV38);
  const step4Done = Boolean(firmwareOnRealSd || w.firmwareCopiedManual || w.cameraFlashedV38);
  const step5Done = Boolean(w.cameraFlashedV38);
  const step6Done = Boolean(w.sdRuntimeDeployed || (w.cameraFlashedV38 && coreOnRealSd) || w.completedAt);

  const statuses = [
    {
      ...CLEAN_BODY_STEPS[0],
      done: step1Done,
      tone: step1Done ? 'ok' : 'muted',
      statusLabel: step1Done ? '准备就绪' : '待确认',
    },
    {
      ...CLEAN_BODY_STEPS[1],
      done: step2Done,
      tone: calBackedUp ? 'ok' : (w.backupSkipped ? 'warn' : 'muted'),
      statusLabel: calBackedUp ? '已备份' : (w.backupSkipped ? '已跳过' : '强烈建议'),
    },
    {
      ...CLEAN_BODY_STEPS[2],
      done: step3Done,
      tone: step3Done ? 'ok' : 'muted',
      statusLabel: firmwareReady ? '已生成/验真' : (step3Done ? '已完成' : '待准备'),
    },
    {
      ...CLEAN_BODY_STEPS[3],
      done: step4Done,
      tone: step4Done ? 'ok' : 'muted',
      statusLabel: firmwareOnRealSd ? '卡上已就绪' : (w.firmwareCopiedManual || w.cameraFlashedV38 ? '已确认写卡' : '待写入 SD'),
    },
    {
      ...CLEAN_BODY_STEPS[4],
      done: step5Done,
      tone: step5Done ? 'ok' : (usbUnlocked ? 'info' : 'muted'),
      statusLabel: step5Done ? '已刷入 V3.80' : (usbUnlocked ? '已跳签，待机内点更新' : '待跳签刷入'),
    },
    {
      ...CLEAN_BODY_STEPS[5],
      done: step6Done,
      tone: step6Done ? 'ok' : 'muted',
      statusLabel: step6Done ? '已部署启航' : (coreOnRealSd ? '卡上已有 Core' : '待部署插件'),
    },
  ];

  const completedCount = statuses.filter(s => s.done).length;
  const firstIncomplete = statuses.findIndex(s => !s.done);
  return {
    steps: statuses,
    completedCount,
    totalSteps: statuses.length,
    allDone: completedCount === statuses.length,
    recommendedStep: firstIncomplete === -1 ? statuses.length - 1 : firstIncomplete,
  };
}

export function shouldAutoOpenCleanBodyWizard({ hash = '', safety = null, wizard = null } = {}) {
  const cleanHash = String(hash || '').replace(/^#\/?/, '').trim();
  if (cleanHash) return false;
  const s = safety || defaultSafetyState();
  const w = wizard || defaultWizardState();
  if (s.hasFlashedBefore) return false;
  if (w.dismissedLanding || w.alreadyHasBase || w.completedAt) return false;
  return true;
}
