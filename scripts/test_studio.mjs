#!/usr/bin/env node
/**
 * Automated unit & contract test suite for Lumen Studio:
 *   1. Registry + studio_sync.json hydration (24 plugins, zero CINEA2/LOGC3 public downloads)
 *   2. WebUSB 04DA:2370 dual-baseline signature unlock protocol (1:1 s5m2_sig_unlock.py selftest)
 *   3. UPD\0 loader1 h1 classification & SD.DAT secret guard
 *   4. Pure-JS PKZIP archive builder integrity (verified via CRC32 & structure)
 *   5. Real-binary fetcher refusal of missing stock-asset binaries (no silent dummy stubs)
 *   6. Hook-driven 3:2 in-camera menu & Core STA/AP Wi-Fi subpage rendering
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

import {
  CORE_RELEASES,
  PLUGIN_CATALOG,
  applyStudioRegistryData,
  createEmptyDevice,
  getL1PatchManifest,
  getLocalBuildRecipe,
  getPluginById,
  getStudioSync,
} from '../catalog.js';
import {
  BinaryUnavailableError,
  CALIBRATION_WINDOWS,
  CLEAN_BODY_STEPS,
  DRIVER_KIT_MANIFEST,
  STOCK_LOADER1_H1_V37,
  SVC_EEP_SIG_INDEX,
  SVC_KEY_S5M2_SENTINEL_INDEX,
  SVC_KEY_S5M2_V37_INDEX,
  SVC_PID_NORMAL,
  SVC_PID_SERVICE,
  SVC_RTOS_INSN_EXPECT,
  SVC_RTOS_INSN_INDEX,
  backupRealSdConfigAndLogs,
  buildCalibrationBackupZip,
  buildDriverKitZip,
  buildSvcWriteFrame76,
  buildZipArchive,
  classifyLoader1H1,
  crc32,
  deleteRealSdFile,
  evaluateCleanBodyProgress,
  extractS5m2KeyFromLink,
  fetchVerifiedStudioBinary,
  loadSafetyState,
  loadWizardState,
  parseRomBackupTxt,
  parseUpd,
  recordCalibrationBackup,
  recordFlashEvent,
  resetFirstFlashPrompt,
  resetWizardState,
  routeAuxFileToSdPath,
  runCalibrationDumpSession,
  runSvcSigUnlockSelftest,
  runSvcSigUnlockSession,
  saveWizardState,
  scanRealSdDirectory,
  sha256Hex,
  shouldAutoOpenCleanBodyWizard,
  svcFrameChecksum,
  synthesizeLmdBinary,
  verifyRealSdFirmwareFull,
  writeRealSdFileWithVerify,
} from '../binary_inspect.js';
import {
  PANASONIC_S5M2_FW_URL,
  S5M2_V37_KEY_SENTINEL_BYTES,
  aes5CbcDecrypt,
  aes5CbcEncrypt,
  base64ToBytes,
  extractStockV37BinFromFileBytes,
  lz4CompressHC,
  lz4DecompressBlock,
  parseManualS5m2KeyText,
} from '../l1_patcher.js';
import {
  buildActiveLumenMenu,
  renderFullCameraPreview,
  renderMiniCameraPreview,
} from '../camera_preview.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_ROOT = path.resolve(__dirname, '..');

function testRegistryHydration() {
  const indexDoc = JSON.parse(fs.readFileSync(path.join(STUDIO_ROOT, 'registry/index.json'), 'utf-8'));
  const syncDoc = JSON.parse(fs.readFileSync(path.join(STUDIO_ROOT, 'registry/studio_sync.json'), 'utf-8'));
  const l1Doc = JSON.parse(fs.readFileSync(path.join(STUDIO_ROOT, 'registry/l1_patch.json'), 'utf-8'));
  applyStudioRegistryData(indexDoc, syncDoc, l1Doc);
  assert.ok(getL1PatchManifest() && getL1PatchManifest().schema === 'lumen-s5m2-v37-pure-l1-v1', 'l1_patch.json hydrated');

  assert.ok(PLUGIN_CATALOG.length >= 24, `expected >=24 plugins, got ${PLUGIN_CATALOG.length}`);
  const sdbench = getPluginById('SDBENCH');
  const ramdump = getPluginById('RAMDUMP');
  const recMgr = getPluginById('REC_MGR');
  const lckSvc = getPluginById('LCK_SVC');
  const cinea2 = getPluginById('CINEA2');
  const logc3 = getPluginById('LOGC3');

  // Verify local build recipe generation for stock_asset & pure plugins
  const a2Recipe = getLocalBuildRecipe(cinea2);
  assert.equal(a2Recipe.needsV37, true);
  assert.equal(a2Recipe.needsS1m2e, true);
  assert.ok(a2Recipe.buildCmd.includes('lumen-build build plugins/cinelike_a2'));
  assert.ok(a2Recipe.buildCmd.includes('--dec-v37') && a2Recipe.buildCmd.includes('--dec-s1m2e'));
  assert.ok(a2Recipe.decryptCmd.includes('--targets compress_pr,postboot1_r,postboot3_r,osddata --decompress-pr'));
  assert.ok(a2Recipe.decryptCmd.includes('--targets compress_pr,osdover --decompress-pr'));

  const lc3Recipe = getLocalBuildRecipe(logc3);
  assert.equal(lc3Recipe.needsV37, true);
  assert.equal(lc3Recipe.needsS1m2e, true);
  assert.ok(lc3Recipe.buildCmd.includes('plugins/arri_logc3'));

  const recRecipe = getLocalBuildRecipe(recMgr);
  assert.equal(recRecipe.needsV37, true);
  assert.equal(recRecipe.needsS1m2e, false);
  assert.ok(recRecipe.buildCmd.includes('plugins/rec_mgr'));

  const sdbRecipe = getLocalBuildRecipe(sdbench);
  assert.equal(sdbRecipe.needsV37, false);
  assert.equal(sdbRecipe.needsS1m2e, false);
  assert.equal(sdbRecipe.decryptCmd, '');

  // Verify per-plugin release_tag / release_url hydration when present
  const patchedIdx = structuredClone(indexDoc);
  const sdbRaw = patchedIdx.plugins.find(x => x.plugin_id === 'SDBENCH');
  sdbRaw.release_tag = 'plugin/SDBENCH-v1.0.0';
  sdbRaw.release_url = 'https://github.com/LumenIO/lumen/releases/tag/plugin/SDBENCH-v1.0.0';
  sdbRaw.released_at = '2026-12-29T09:00:00Z';
  applyStudioRegistryData(patchedIdx, syncDoc, l1Doc);
  assert.equal(getPluginById('SDBENCH').releaseTag, 'plugin/SDBENCH-v1.0.0');
  assert.equal(getPluginById('SDBENCH').releaseUrl, 'https://github.com/LumenIO/lumen/releases/tag/plugin/SDBENCH-v1.0.0');
  applyStudioRegistryData(indexDoc, syncDoc, l1Doc);

  assert.ok(sdbench && sdbench.distPath === 'dist/SDBENCH.LMD', 'SDBENCH hydrated with distPath');
  assert.ok(ramdump && ramdump.verifyTier === 'hw_verified', 'RAMDUMP hydrated as hw_verified');
  assert.ok(recMgr && recMgr.category === 'quality', 'REC_MGR category synced to quality');
  assert.ok(lckSvc && lckSvc.distPath === 'dist/LCK_SVC.LMD', 'LCK_SVC hydrated with distPath');
  assert.equal(cinea2.distPath, '', 'CINEA2 must never publish distPath');
  assert.equal(cinea2.downloadUrl, '', 'CINEA2 must never publish downloadUrl');
  assert.equal(logc3.distPath, '', 'LOGC3 must never publish distPath');
  assert.equal(logc3.downloadUrl, '', 'LOGC3 must never publish downloadUrl');

  const sync = getStudioSync();
  assert.equal(sync.loaded, true);
  assert.equal(CORE_RELEASES[0].abiVer, 15);
  assert.equal(CORE_RELEASES[0].distPath, 'dist/LUMEN.LMD');
  console.log('  [PASS] registry + studio_sync.json hydration (24 plugins, policy intact)');
}

async function testWebUsbSigUnlockProtocol() {
  // Whitelist guards
  assert.throws(() => buildSvcWriteFrame76(SVC_EEP_SIG_INDEX + 1, 1), /白名单/);
  assert.throws(() => buildSvcWriteFrame76(SVC_EEP_SIG_INDEX, 2), /非法/);
  const f1 = buildSvcWriteFrame76(SVC_EEP_SIG_INDEX, 1);
  assert.equal(f1.length, 16);
  assert.equal(f1[14], svcFrameChecksum(f1));
  assert.equal(f1[15], 0);

  function createMockLink(memInit) {
    const mem = new Map(Object.entries(memInit).map(([k, v]) => [Number(k), v]));
    const queue = [];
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
          queue.push(new Uint8Array([0x08]), rep);
        } else if (op === 0x76) {
          const val = dv.getUint32(8, true) & 0xFFFF;
          mem.set(idx, val);
          writes.push([idx, val]);
          const rep = new Uint8Array(16);
          rep.set([0x08, 0x00, 0xFF, 0x01]);
          rep[14] = svcFrameChecksum(rep);
          queue.push(new Uint8Array([0x08]), rep);
        }
      },
      async rd(n) {
        return queue.shift().subarray(0, n);
      },
    };
  }

  const lo = SVC_RTOS_INSN_EXPECT[0] | (SVC_RTOS_INSN_EXPECT[1] << 8);
  const hi = SVC_RTOS_INSN_EXPECT[2] | (SVC_RTOS_INSN_EXPECT[3] << 8);
  const noop = async () => {};

  // 1) unlock 0 -> 1, check, restore 1 -> 0
  const lnk = createMockLink({ [SVC_EEP_SIG_INDEX]: 0x0000, [SVC_RTOS_INSN_INDEX]: lo, [SVC_RTOS_INSN_INDEX + 1]: hi });
  const r1 = await runSvcSigUnlockSession(lnk, { mode: 'unlock', delayMs: 0, sleepFn: noop });
  assert.equal(r1.before, 0);
  assert.equal(r1.after, 1);
  assert.equal(r1.unlocked, true);
  assert.equal(lnk.writes.length, 1);

  const r2 = await runSvcSigUnlockSession(lnk, { mode: 'check', delayMs: 0, sleepFn: noop });
  assert.equal(r2.unlocked, true);
  assert.equal(r2.wrote, false);

  const r3 = await runSvcSigUnlockSession(lnk, { mode: 'restore', delayMs: 0, sleepFn: noop });
  assert.equal(r3.after, 0);
  assert.equal(lnk.writes.length, 2);

  // 2) abnormal value -> hard abort with ZERO writes
  const badVal = createMockLink({ [SVC_EEP_SIG_INDEX]: 0xBEEF, [SVC_RTOS_INSN_INDEX]: lo, [SVC_RTOS_INSN_INDEX + 1]: hi });
  await assert.rejects(() => runSvcSigUnlockSession(badVal, { mode: 'unlock', delayMs: 0, sleepFn: noop }), /异常值/);
  assert.equal(badVal.writes.length, 0);

  // 3) V3.7 baseline mismatch -> hard abort with ZERO writes
  const badVer = createMockLink({ [SVC_EEP_SIG_INDEX]: 0x0000, [SVC_RTOS_INSN_INDEX]: 0x1234, [SVC_RTOS_INSN_INDEX + 1]: 0x5678 });
  await assert.rejects(() => runSvcSigUnlockSession(badVer, { mode: 'unlock', delayMs: 0, sleepFn: noop }), /基线不符/);
  assert.equal(badVer.writes.length, 0);

  // 4) Built-in interactive selftest (4/4) & USB PID constants
  assert.equal(SVC_PID_SERVICE, 0x2370);
  assert.equal(SVC_PID_NORMAL, 0x2382);
  const stLogs = [];
  const stRes = await runSvcSigUnlockSelftest((line) => stLogs.push(line));
  assert.equal(stRes.ok, true);
  assert.equal(stRes.passed, 4);
  assert.equal(stRes.total, 4);
  assert.ok(stLogs.some(l => l.includes('4/4')));

  console.log('  [PASS] WebUSB 04DA:2370 dual-baseline unlock protocol, guards & 4/4 selftest');
}

// Parse STORE-compressed PKZIP entries back out for strict verification
function parseStoreZip(zipBytes) {
  const dv = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  const td = new TextDecoder();
  const entries = new Map();
  let off = 0;
  while (off + 4 <= zipBytes.length && dv.getUint32(off, true) === 0x04034B50) {
    const flags = dv.getUint16(off + 6, true);
    const comp = dv.getUint16(off + 8, true);
    const wantCrc = dv.getUint32(off + 14, true);
    const size = dv.getUint32(off + 18, true);
    const nameLen = dv.getUint16(off + 26, true);
    const extraLen = dv.getUint16(off + 28, true);
    assert.equal(comp, 0, 'STORE compression');
    assert.equal(flags & 0x0800, 0x0800, 'UTF-8 filename flag');
    const name = td.decode(zipBytes.subarray(off + 30, off + 30 + nameLen));
    const dataStart = off + 30 + nameLen + extraLen;
    const data = zipBytes.subarray(dataStart, dataStart + size);
    assert.equal(crc32(data), wantCrc, `ZIP entry CRC32 match for ${name}`);
    entries.set(name, data);
    off = dataStart + size;
  }
  return entries;
}

async function testDriverKitZipAndEncodings() {
  const zipBytes = await buildDriverKitZip({
    fetchText: async (relPath) => fs.readFileSync(path.join(STUDIO_ROOT, relPath), 'utf-8'),
  });
  const dv = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  assert.equal(dv.getUint32(0, true), 0x04034B50);
  assert.equal(dv.getUint32(zipBytes.length - 22, true), 0x06054B50);
  assert.equal(dv.getUint16(zipBytes.length - 12, true), DRIVER_KIT_MANIFEST.length);

  const entries = parseStoreZip(zipBytes);
  assert.equal(entries.size, DRIVER_KIT_MANIFEST.length);

  const td = new TextDecoder();
  for (const item of DRIVER_KIT_MANIFEST) {
    const raw = entries.get(item.zipPath);
    assert.ok(raw && raw.length > 0, `missing driver zip entry ${item.zipPath}`);
    const hasBom = raw.length >= 3 && raw[0] === 0xEF && raw[1] === 0xBB && raw[2] === 0xBF;
    assert.equal(hasBom, item.bom, `BOM mismatch on ${item.zipPath}`);
    const body = hasBom ? raw.subarray(3) : raw;
    const txt = td.decode(body);
    if (item.crlf) {
      assert.ok(txt.includes('\r\n'), `expected CRLF in ${item.zipPath}`);
      assert.ok(!/(^|[^\r])\n/.test(txt), `bare LF found in CRLF file ${item.zipPath}`);
    } else {
      assert.ok(!txt.includes('\r\n'), `unexpected CRLF in LF file ${item.zipPath}`);
    }
  }

  const winInf = td.decode(entries.get('Lumen-S5M2-WinUSB-Driver/windows/lumen_s5m2_winusb.inf'));
  assert.ok(winInf.includes('VID_04DA&PID_2370'), 'WinUSB INF targets 04DA:2370');
  assert.ok(winInf.includes('DeviceInterfaceGUIDs'), 'WinUSB INF declares DeviceInterfaceGUIDs');
  assert.ok(winInf.includes('88BAE032-5A81-49F0-BC3D-A4FF138216D6'), 'WinUSB INF uses USBDevice class GUID');

  const cdcInf = td.decode(entries.get('Lumen-S5M2-WinUSB-Driver/windows/lumen_s5m2_cdc.inf'));
  assert.ok(cdcInf.includes('VID_04DA&PID_FFFE'), 'CDC INF targets 04DA:FFFE');
  assert.ok(cdcInf.includes('usbser.inf'), 'CDC INF delegates to inbox usbser.inf');

  const udev = td.decode(entries.get('Lumen-S5M2-WinUSB-Driver/linux/99-lumen-s5m2.rules'));
  assert.ok(udev.includes('2370') && udev.includes('fffe'), 'udev rules cover 04DA:2370 and 04DA:FFFE');

  console.log(`  [PASS] Windows/Linux USB driver kit ZIP (${entries.size} files, BOM/CRLF/LF & INF verified)`);
}

// In-memory File System Access API mock for real SD streaming/delete/scan/verify tests
function createMockSdRoot(name = 'LUMIX_SD_MOCK', { corruptNextRead = false } = {}) {
  const state = { corruptNextRead };
  function makeFileHandle(fileName, initialBytes = new Uint8Array(0)) {
    let stored = new Uint8Array(initialBytes);
    return {
      kind: 'file',
      name: fileName,
      async getFile() {
        let view = stored;
        if (state.corruptNextRead) {
          state.corruptNextRead = false;
          view = new Uint8Array(stored);
          if (view.length > 0) view[view.length - 1] ^= 0xFF;
        }
        return {
          name: fileName,
          size: view.length,
          async arrayBuffer() { return view.slice().buffer; },
          slice(start = 0, end = view.length) {
            const sub = view.subarray(start, end);
            return { async arrayBuffer() { return sub.slice().buffer; } };
          },
        };
      },
      async createWritable() {
        const chunks = [];
        let aborted = false;
        return {
          async write(chunk) {
            const u8 = chunk instanceof Uint8Array ? new Uint8Array(chunk) : new Uint8Array(chunk);
            chunks.push(u8);
          },
          async abort() { aborted = true; },
          async close() {
            if (aborted) return;
            const total = chunks.reduce((s, c) => s + c.length, 0);
            const merged = new Uint8Array(total);
            let off = 0;
            for (const c of chunks) { merged.set(c, off); off += c.length; }
            stored = merged;
          },
        };
      },
    };
  }
  function makeDirHandle(dirName) {
    const children = new Map();
    return {
      kind: 'directory',
      name: dirName,
      async queryPermission() { return 'granted'; },
      async requestPermission() { return 'granted'; },
      async getDirectoryHandle(subName, opts = {}) {
        const existing = children.get(subName);
        if (existing) {
          if (existing.kind !== 'directory') throw new Error(`Not a directory: ${subName}`);
          return existing;
        }
        if (opts.create) {
          const d = makeDirHandle(subName);
          children.set(subName, d);
          return d;
        }
        const err = new Error(`NotFoundError: ${subName}`);
        err.name = 'NotFoundError';
        throw err;
      },
      async getFileHandle(fileName, opts = {}) {
        const existing = children.get(fileName);
        if (existing) {
          if (existing.kind !== 'file') throw new Error(`Not a file: ${fileName}`);
          return existing;
        }
        if (opts.create) {
          const f = makeFileHandle(fileName);
          children.set(fileName, f);
          return f;
        }
        const err = new Error(`NotFoundError: ${fileName}`);
        err.name = 'NotFoundError';
        throw err;
      },
      async removeEntry(entryName) {
        if (!children.has(entryName)) {
          const err = new Error(`NotFoundError: ${entryName}`);
          err.name = 'NotFoundError';
          throw err;
        }
        children.delete(entryName);
      },
      async *entries() {
        for (const pair of children.entries()) yield pair;
      },
    };
  }
  const root = makeDirHandle(name);
  root._state = state;
  return root;
}

function buildSyntheticValidUpd({ fwVersion = 0x0380, loader1Hex = STOCK_LOADER1_H1_V37, totalSize = 8192 } = {}) {
  const buf = new Uint8Array(totalSize);
  const dv = new DataView(buf.buffer);
  const te = new TextEncoder();
  buf.set(te.encode('UPD\0'), 0);
  buf.set(te.encode('MC8223'), 0x0C);
  dv.setUint16(0x1E, fwVersion, true);
  // Partition table at 0x200 (10 dummy entries, entry 1 = loader1 with stock h1)
  const tblBase = 0x200;
  const names = ['boot', 'loader1', 'loader2', 'loader3', 'storage', 'eep_fix', 'program', 'dummy7', 'dummy8', 'dummy9'];
  dv.setUint32(tblBase, names.length, true);
  for (let i = 0; i < names.length; i++) {
    const p = tblBase + 4 + i * 92;
    buf.set(te.encode(names[i]), p);
    const sz = ['boot', 'loader2', 'loader3', 'storage'].includes(names[i]) ? 0 : 0x1000;
    dv.setUint32(p + 16, sz, true);
    dv.setUint32(p + 24, 1, true);
    if (i === 1) {
      for (let b = 0; b < 32; b++) {
        buf[p + 28 + b] = parseInt(loader1Hex.slice(b * 2, b * 2 + 2), 16);
      }
    }
  }
  const bodyCrc = crc32(buf.subarray(0x200));
  dv.setUint32(0x40, bodyCrc, true);
  return buf;
}

async function testRealSdStreamingAndManagement() {
  const root = createMockSdRoot('S5M2_EXFAT_64G');

  // 1) Multi-chunk (>4 MiB) streaming write + byte-for-byte readback + CRC32
  const bigBuf = new Uint8Array(5 * 1024 * 1024 + 123);
  for (let i = 0; i < bigBuf.length; i += 4093) bigBuf[i] = (i * 31) & 0xFF;
  const progMsgs = [];
  const bigRes = await writeRealSdFileWithVerify(root, ['BIGTEST.BIN'], bigBuf, (pct, msg) => progMsgs.push([pct, msg]));
  assert.equal(bigRes.verified, true);
  assert.equal(bigRes.size, bigBuf.length);
  assert.ok(progMsgs.some(([, m]) => m.includes('流式写入')), 'reports streaming write progress');
  assert.ok(progMsgs.some(([, m]) => m.includes('回读')), 'reports chunked readback verification');

  // 2) SD.DAT secret redline block & corruption detection
  await assert.rejects(() => writeRealSdFileWithVerify(root, ['SD.DAT'], new Uint8Array(129024)), /SD\.DAT/);
  root._state.corruptNextRead = true;
  await assert.rejects(() => writeRealSdFileWithVerify(root, ['LUMIX', 'MODS', 'CORRUPT.LMD'], new Uint8Array([1, 2, 3, 4])), /校验失败/);

  // 3) Write Core, Plugin, LIST.TXT, KV/Logs, and valid synthetic S5M2_V38.BIN
  const coreBin = synthesizeLmdBinary({ pluginId: 'LUMEN', role: 'core', version: '0.2.6', coreAbiProvided: 15, titleZh: 'LumenCore' });
  const modBin = synthesizeLmdBinary({ pluginId: 'SDBENCH', version: '1.0.0', coreAbiMin: 15, titleZh: '卡速基准' });
  await writeRealSdFileWithVerify(root, ['LUMIX', 'LUMEN.LMD'], coreBin);
  await writeRealSdFileWithVerify(root, ['LUMIX', 'MODS', 'SDBENCH.LMD'], modBin);
  await writeRealSdFileWithVerify(root, ['LUMIX', 'MODS', 'LIST.TXT'], new TextEncoder().encode('SDBENCH.LMD\n'));
  await writeRealSdFileWithVerify(root, ['LUMIX', 'UD_A.BIN'], new Uint8Array([0x55, 0x44, 0x41, 0x31]));
  await writeRealSdFileWithVerify(root, ['LUMIX', 'UD_B.BIN'], new Uint8Array([0x55, 0x44, 0x42, 0x31]));
  await writeRealSdFileWithVerify(root, ['LUMIX', 'CORE.LOG'], new TextEncoder().encode('S5M2_CORE_V1 abi=15 seg2=1\n'));
  await deleteRealSdFile(root, ['BIGTEST.BIN']);

  const updBin = buildSyntheticValidUpd({ fwVersion: 0x0380 });
  await writeRealSdFileWithVerify(root, ['S5M2_V38.BIN'], updBin);
  const sampleRomTxt = [
    '###### EEPROM DATA INFORMATION ######',
    '#@1:02     : AREA          : ADJUST',
    '#@2:00     : TYPE          : ROM',
    '#@3:000000 : START ADDRESS : 0x000000h',
    '#@4:000020 : DATA  SIZE    : 0x000020h',
    '#####################################',
    '     L0   L1   L2   L3   L4   L5   L6   L7   L8   L9   La   Lb   Lc   Ld   Le   Lf',
    'H000 53,35,4d,32,01,02,03,04,00,00,00,00,aa,bb,cc,dd,',
    'H001 10,20,30,40,00,00,00,00,00,00,00,00,de,ad,be,ef,',
    '',
  ].join('\r\n');
  await writeRealSdFileWithVerify(root, ['S5M2A.TXT'], new TextEncoder().encode(sampleRomTxt));

  // 4) Scan real SD directory & full stream-verify firmware
  const scanned = await scanRealSdDirectory(root);
  assert.equal(scanned.core.present, true);
  assert.equal(scanned.core.abiVer, 15);
  assert.equal(scanned.installed.length, 1);
  assert.equal(scanned.installed[0].id, 'SDBENCH');
  assert.equal(scanned.sdFirmware.present, true);
  assert.equal(scanned.sdFirmware.filename, 'S5M2_V38.BIN');
  assert.equal(scanned.sdFirmware.loader1Status, 'stock');
  assert.equal(scanned.sdFirmware.loader1Ok, true);
  assert.equal(scanned.sdFirmware.emptyBootPartsOk, true);
  assert.equal(scanned.romBackupFiles.length, 1);
  assert.equal(scanned.romBackupFiles[0].area, 'ADJUST');
  assert.equal(scanned.romBackupFiles[0].size, 32);
  assert.equal(scanned.romBackupFiles[0].sizeOk, true);

  const fwFull = await verifyRealSdFirmwareFull(root, 'S5M2_V38.BIN');
  assert.equal(fwFull.allOk, true);
  assert.equal(fwFull.crcOk, true);
  assert.equal(fwFull.loader1Ok, true);
  assert.equal(fwFull.versionOk, true);

  // 5) Backup KV + Logs ZIP
  const backup = await backupRealSdConfigAndLogs(root);
  const bEntries = parseStoreZip(backup.zipBytes);
  assert.equal(bEntries.size, 4);
  assert.ok(bEntries.has('LUMIX/UD_A.BIN') && bEntries.has('LUMIX/UD_B.BIN') && bEntries.has('LUMIX/CORE.LOG') && bEntries.has('LUMIX/MODS/LIST.TXT'));

  // 6) Protected delete guard & normal plugin/firmware delete
  for (const prot of [['LUMIX', 'UD_A.BIN'], ['LUMIX', 'UD_B.BIN'], ['LUMIX', 'LUMEN.LMD'], ['LUMIX', 'WIFI.CFG'], ['DCIM'], ['SD.DAT']]) {
    await assert.rejects(() => deleteRealSdFile(root, prot), /安全护栏/);
  }
  await deleteRealSdFile(root, ['LUMIX', 'MODS', 'SDBENCH.LMD']);
  await deleteRealSdFile(root, ['S5M2_V38.BIN']);
  const afterDel = await scanRealSdDirectory(root);
  assert.equal(afterDel.installed.length, 0);
  assert.equal(afterDel.sdFirmware.present, false);

  console.log('  [PASS] real SD 4 MiB streaming write/readback, delete guards, full UPD verify & KV/log backup');
}

function testAuxRouting() {
  assert.deepEqual(routeAuxFileToSdPath('Kodak 2383.cube').segments, ['LUMIX', 'LUT', 'LIST1', 'KODAK238.CUBE']);
  assert.deepEqual(routeAuxFileToSdPath('leica_m11.raw').segments, ['LUMIX', 'SHUTTER', 'LEICA_M1.RAW']);
  assert.deepEqual(routeAuxFileToSdPath('reid.bin').segments, ['LUMIX', 'REID.BIN']);
  assert.deepEqual(routeAuxFileToSdPath('WIFISRV.ELF').segments, ['LUMIX', 'WIFISRV.ELF']);
  assert.throws(() => routeAuxFileToSdPath('SD.DAT', 129024), /SD\.DAT/);
  assert.throws(() => routeAuxFileToSdPath('photo.jpg'), /不支持/);
  console.log('  [PASS] auxiliary file S5M2 SD path routing & SD.DAT guard');
}

async function testCalibrationBackupAndSafetyState() {
  // 1) ROM BACKUP parser (both 8-bit S5M2 and 16-bit S1M2 formats) + ZIP builder
  const s5m2Txt = [
    '###### EEPROM DATA INFORMATION ######',
    '#@1:02     : AREA          : ADJUST',
    '#@2:00     : TYPE          : ROM',
    '#@3:000000 : START ADDRESS : 0x000000h',
    '#@4:000010 : DATA  SIZE    : 0x000010h',
    '#####################################',
    'H000 53,35,4d,32,01,02,03,04,00,00,00,00,aa,bb,cc,dd,',
  ].join('\n');
  const p8 = parseRomBackupTxt(s5m2Txt, 'S5M2A.TXT');
  assert.equal(p8.valid, true);
  assert.equal(p8.area, 'ADJUST');
  assert.equal(p8.size, 16);
  assert.equal(p8.sizeOk, true);
  assert.equal(p8.bytes[0], 0x53);
  assert.equal(p8.bytes[15], 0xDD);

  const s1m2Txt = [
    '###### EEPROM DATA INFORMATION ######',
    '#@1:03     : AREA          : FIX ONLY',
    '#@2:00     : TYPE          : ROM',
    '#@3:000000 : START ADDRESS : 0x000000h',
    '#@4:000004 : DATA  SIZE    : 0x000004h',
    '#####################################',
    'H000 1234,5678,0000,abcd,',
  ].join('\n');
  const p16 = parseRomBackupTxt(s1m2Txt, 'S1m2F.TXT');
  assert.equal(p16.valid, true);
  assert.equal(p16.area, 'FIX');
  assert.equal(p16.size, 8);
  assert.equal(p16.sizeOk, true);
  assert.deepEqual(Array.from(p16.bytes), [0x12, 0x34, 0x56, 0x78, 0x00, 0x00, 0xAB, 0xCD]);
  assert.equal(parseRomBackupTxt('not a rom backup', 'BAD.TXT').valid, false);

  const calZip = await buildCalibrationBackupZip({
    source: 'rom-backup-sd',
    regions: [{ area: p8.area, filename: 'eeprom_adjust.bin', bytes: p8.bytes }],
    rawTxtFiles: [{ filename: p8.filename, rawText: p8.rawText }],
  });
  const calEntries = parseStoreZip(calZip.zipBytes);
  assert.ok(calEntries.has('raw/S5M2A.TXT') && calEntries.has('bin/eeprom_adjust.bin'));
  assert.ok(calEntries.has('MANIFEST.json') && calEntries.has('SHA256SUMS.txt') && calEntries.has('README-校准备份说明.txt'));

  // 2) WebUSB 0x75 strict read-only calibration dump + V3.7 baseline guard + resumable recovery
  const tempWin = CALIBRATION_WINDOWS.find(w => w.id === 'temp');
  const lo = SVC_RTOS_INSN_EXPECT[0] | (SVC_RTOS_INSN_EXPECT[1] << 8);
  const hi = SVC_RTOS_INSN_EXPECT[2] | (SVC_RTOS_INSN_EXPECT[3] << 8);
  const noop = async () => {};

  function createCalLink({ badBaseline = false, failAtRead = -1 } = {}) {
    const q = [];
    let readCount = 0;
    let sawWrite = false;
    return {
      get sawWrite() { return sawWrite; },
      async ctrl() {},
      async wr(frame) {
        const op = frame[3];
        if (op !== 0x75) { sawWrite = true; throw new Error(`unexpected opcode 0x${op.toString(16)}`); }
        const idx = new DataView(frame.buffer, frame.byteOffset, frame.byteLength).getUint32(4, true);
        let val = 0;
        if (idx === SVC_RTOS_INSN_INDEX) val = badBaseline ? 0x1234 : lo;
        else if (idx === SVC_RTOS_INSN_INDEX + 1) val = badBaseline ? 0x5678 : hi;
        else {
          readCount++;
          if (failAtRead > 0 && readCount === failAtRead) {
            throw new Error('simulated OUT-timeout');
          }
          const off = idx - tempWin.startIndex;
          val = ((off * 37) ^ 0xA55A) & 0xFFFF;
        }
        const rep = new Uint8Array(16);
        rep.set([0x08, 0x00, 0xFF, 0x36]);
        new DataView(rep.buffer).setUint16(4, val, true);
        rep[14] = svcFrameChecksum(rep);
        q.push(new Uint8Array([0x08]), rep);
      },
      async rd(n) { return q.shift().subarray(0, n); },
    };
  }

  // Must abort on non-V3.7 baseline without reading calibration window
  const badLnk = createCalLink({ badBaseline: true });
  await assert.rejects(
    () => runCalibrationDumpSession(badLnk, { regionIds: ['temp'], delayMs: 0, sleepFn: noop }),
    /基线不符/
  );
  assert.equal(badLnk.sawWrite, false);

  // Interrupt mid-dump at halfword 1000, preserve resumeMap, then resume cleanly to 4096
  const resumeMap = new Map();
  const lnk1 = createCalLink({ failAtRead: 1001 });
  await assert.rejects(
    () => runCalibrationDumpSession(lnk1, { regionIds: ['temp'], resumeMap, delayMs: 0, sleepFn: noop }),
    /断点/
  );
  assert.equal(resumeMap.get('temp').doneHalfwords, 1000);
  assert.equal(lnk1.sawWrite, false);

  const lnk2 = createCalLink();
  const dumpRes = await runCalibrationDumpSession(lnk2, { regionIds: ['temp'], resumeMap, delayMs: 0, sleepFn: noop });
  assert.equal(dumpRes.ok, true);
  assert.equal(dumpRes.regions.length, 1);
  assert.equal(dumpRes.regions[0].size, tempWin.bytes);
  assert.equal(lnk2.sawWrite, false);
  // Verify halfword 0 and halfword 1500 match deterministic pattern across resume boundary
  const dvOut = new DataView(dumpRes.regions[0].bytes.buffer);
  assert.equal(dvOut.getUint16(0, true), (0 ^ 0xA55A) & 0xFFFF);
  assert.equal(dvOut.getUint16(1500 * 2, true), ((1500 * 37) ^ 0xA55A) & 0xFFFF);

  // 3) Browser localStorage first-flash & calibration backup state tracking
  const store = new Map();
  const mockStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
  };
  let s = loadSafetyState(mockStorage);
  assert.equal(s.hasFlashedBefore, false);
  assert.equal(s.calibrationBackup.completed, false);

  s = recordCalibrationBackup({ method: 'rom-backup-sd', areas: ['ADJUST', 'FIX'], sha256Summary: 'abcd1234' }, mockStorage);
  assert.equal(s.calibrationBackup.completed, true);
  assert.deepEqual(s.calibrationBackup.areas, ['ADJUST', 'FIX']);

  s = recordFlashEvent({ action: 'webusb-sig-unlock', target: '04DA:2370' }, mockStorage);
  assert.equal(s.hasFlashedBefore, true);
  assert.equal(s.flashCount, 1);
  const firstAt = s.firstFlashAt;
  s = recordFlashEvent({ action: 'sd-firmware-write', target: 'S5M2_V38.BIN' }, mockStorage);
  assert.equal(s.flashCount, 2);
  assert.equal(s.firstFlashAt, firstAt);

  s = resetFirstFlashPrompt({ clearBackup: false }, mockStorage);
  assert.equal(s.hasFlashedBefore, false);
  assert.equal(s.flashCount, 0);
  assert.equal(s.calibrationBackup.completed, true);

  console.log('  [PASS] calibration backup (ROM BACKUP + WebUSB 0x75 resume) & browser-local first-flash state');
}

async function testPureL1PatcherCryptoLz4AndKeySchemes() {
  // 1) Verify registry/l1_patch.json open-source sd_loader manifest
  const l1Doc = JSON.parse(fs.readFileSync(path.join(STUDIO_ROOT, 'registry/l1_patch.json'), 'utf-8'));
  assert.equal(l1Doc.schema, 'lumen-s5m2-v37-pure-l1-v1');
  assert.equal(l1Doc.target_fw_hex, '0x0374');
  assert.equal(l1Doc.output_fw_hex, '0x0380');
  const loaderBytes = base64ToBytes(l1Doc.loader_b64);
  assert.equal(loaderBytes.length, l1Doc.loader_size);
  assert.equal(await sha256Hex(loaderBytes), l1Doc.loader_sha256);

  // 2) AES-5 CBC encrypt/decrypt roundtrip on multi-block payload
  const syntheticKey = new Uint8Array([0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xAA, 0xBB, 0xCC, 0xDD, 0xEE, 0xFF]);
  const iv = new Uint8Array([0x10, 0x20, 0x30, 0x40, 0x50, 0x60, 0x70, 0x80, 0x90, 0xA0, 0xB0, 0xC0, 0xD0, 0xE0, 0xF0, 0x01]);
  const plain = new Uint8Array(4096);
  for (let i = 0; i < plain.length; i++) plain[i] = (i * 73 + 19) & 0xFF;
  const ct = aes5CbcEncrypt(plain, syntheticKey, iv);
  assert.notDeepEqual(ct, plain, 'AES-5 encrypts plaintext');
  const dec = aes5CbcDecrypt(ct, syntheticKey, iv);
  assert.deepEqual(dec, plain, 'AES-5 decrypt roundtrips bit-for-bit');

  // 3) LZ4-HC compress + decompress roundtrip
  const lzSrc = new Uint8Array(131072);
  const phrase = new TextEncoder().encode('LUMIX_S5M2_V37_PURE_L1_SD_LOADER_TEST_BLOCK_');
  for (let i = 0; i < lzSrc.length; i++) {
    lzSrc[i] = (i % 512 < 384) ? phrase[i % phrase.length] : ((i * 131) & 0xFF);
  }
  const lzPacked = lz4CompressHC(lzSrc, { maxChain: 32, goodLen: 28 });
  assert.ok(lzPacked.length < lzSrc.length / 2, `LZ4-HC achieved strong compression (${lzPacked.length} / ${lzSrc.length})`);
  const lzBack = lz4DecompressBlock(lzPacked, lzSrc.length);
  assert.deepEqual(lzBack, lzSrc, 'LZ4-HC decompress roundtrip exact match');

  // 4) Scheme 1 WebUSB read-only key extraction (V3.7 baseline + 1.0f sentinel + SHA-256 + zero writes)
  const synSha = await sha256Hex(syntheticKey);
  const lo = SVC_RTOS_INSN_EXPECT[0] | (SVC_RTOS_INSN_EXPECT[1] << 8);
  const hi = SVC_RTOS_INSN_EXPECT[2] | (SVC_RTOS_INSN_EXPECT[3] << 8);
  const noop = async () => {};

  function mkKeyLink({ badBaseline = false, badSentinel = false, badKey = false } = {}) {
    const q = [];
    let sawWrite = false;
    return {
      get sawWrite() { return sawWrite; },
      async ctrl() {},
      async wr(frame) {
        if (frame[3] !== 0x75) { sawWrite = true; throw new Error('write forbidden'); }
        const idx = new DataView(frame.buffer, frame.byteOffset, frame.byteLength).getUint32(4, true);
        let val = 0;
        if (idx === SVC_RTOS_INSN_INDEX) val = badBaseline ? 0x9999 : lo;
        else if (idx === SVC_RTOS_INSN_INDEX + 1) val = badBaseline ? 0x8888 : hi;
        else if (idx >= SVC_KEY_S5M2_SENTINEL_INDEX && idx < SVC_KEY_S5M2_SENTINEL_INDEX + 4) {
          const i = idx - SVC_KEY_S5M2_SENTINEL_INDEX;
          val = badSentinel ? 0xDEAD : (S5M2_V37_KEY_SENTINEL_BYTES[i * 2] | (S5M2_V37_KEY_SENTINEL_BYTES[i * 2 + 1] << 8));
        } else if (idx >= SVC_KEY_S5M2_V37_INDEX && idx < SVC_KEY_S5M2_V37_INDEX + 8) {
          const i = idx - SVC_KEY_S5M2_V37_INDEX;
          val = badKey ? 0x0000 : (syntheticKey[i * 2] | (syntheticKey[i * 2 + 1] << 8));
        }
        const rep = new Uint8Array(16);
        rep.set([0x08, 0x00, 0xFF, 0x36]);
        new DataView(rep.buffer).setUint16(4, val, true);
        rep[14] = svcFrameChecksum(rep);
        q.push(new Uint8Array([0x08]), rep);
      },
      async rd(n) { return q.shift().subarray(0, n); },
    };
  }

  const okLnk = mkKeyLink();
  const kRes = await extractS5m2KeyFromLink(okLnk, { delayMs: 0, sleepFn: noop, expectedSha256: synSha });
  assert.equal(kRes.ok, true);
  assert.deepEqual(kRes.keyBytes, syntheticKey);
  assert.equal(okLnk.sawWrite, false);

  await assert.rejects(() => extractS5m2KeyFromLink(mkKeyLink({ badBaseline: true }), { delayMs: 0, sleepFn: noop, expectedSha256: synSha }), /V3\.7/);
  await assert.rejects(() => extractS5m2KeyFromLink(mkKeyLink({ badSentinel: true }), { delayMs: 0, sleepFn: noop, expectedSha256: synSha }), /哨兵/);
  await assert.rejects(() => extractS5m2KeyFromLink(mkKeyLink({ badKey: true }), { delayMs: 0, sleepFn: noop, expectedSha256: synSha }), /摘要不匹配/);

  // 5) Scheme 2 offline manual fallback parser (bare hex & multi-model KEYS.md table)
  const mdSample = '| Model | Key |\n| S9 | 11111111111111111111111111111111 |\n| S5M2 | 00112233445566778899aabbccddeeff |\n';
  const parsedManual = await parseManualS5m2KeyText(mdSample, synSha);
  assert.deepEqual(parsedManual.keyBytes, syntheticKey);
  await assert.rejects(() => parseManualS5m2KeyText('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', synSha), /未能匹配/);

  // 6) Official Panasonic .zip in-memory extractor (STORED + DEFLATE-RAW + fast wrong-size reject)
  assert.ok(PANASONIC_S5M2_FW_URL.startsWith('https://av.jpn.support.panasonic.com/'));
  const sampleBin = new Uint8Array(65536);
  sampleBin.set([0x55, 0x50, 0x44, 0x00], 0);
  for (let i = 4; i < sampleBin.length; i++) sampleBin[i] = ((i * 29) ^ (i >>> 5)) & 0xFF;

  // Raw pass-through
  const rawPass = await extractStockV37BinFromFileBytes(sampleBin, 'S5m2_V37.bin', { expectedSize: sampleBin.length });
  assert.equal(rawPass.fromZip, false);
  assert.deepEqual(rawPass.bytes, sampleBin);

  // STORED ZIP with nested folder + extra readme
  const storedZip = buildZipArchive([
    { path: 'S5m2_V37/README.txt', data: 'Panasonic DC-S5M2 Ver.3.7' },
    { path: 'S5m2_V37/S5m2_V37.bin', data: sampleBin },
  ]);
  const exStored = await extractStockV37BinFromFileBytes(storedZip, 'S5m2_V37.zip', { expectedSize: sampleBin.length });
  assert.equal(exStored.fromZip, true);
  assert.equal(exStored.filename, 'S5m2_V37.bin');
  assert.deepEqual(exStored.bytes, sampleBin);

  // Fast wrong-size rejection directly from Central Directory
  await assert.rejects(
    () => extractStockV37BinFromFileBytes(storedZip, 'S5m2_V30.zip', { expectedSize: sampleBin.length + 1024 }),
    /与松下官方 DC-S5M2 V3\.7/
  );

  // Real DEFLATE-RAW (method=8) ZIP archive (matching Panasonic official distribution)
  function buildDeflateZipSingle(entryName, rawBytes) {
    const nameBytes = new TextEncoder().encode(entryName);
    const comp = new Uint8Array(zlib.deflateRawSync(rawBytes));
    const entryCrc = crc32(rawBytes);
    const lh = new Uint8Array(30 + nameBytes.length);
    const ldv = new DataView(lh.buffer);
    ldv.setUint32(0, 0x04034b50, true);
    ldv.setUint16(4, 20, true);
    ldv.setUint16(8, 8, true); // DEFLATE
    ldv.setUint32(14, entryCrc, true);
    ldv.setUint32(18, comp.length, true);
    ldv.setUint32(22, rawBytes.length, true);
    ldv.setUint16(26, nameBytes.length, true);
    lh.set(nameBytes, 30);

    const cd = new Uint8Array(46 + nameBytes.length);
    const cdv = new DataView(cd.buffer);
    cdv.setUint32(0, 0x02014b50, true);
    cdv.setUint16(4, 20, true);
    cdv.setUint16(6, 20, true);
    cdv.setUint16(10, 8, true); // DEFLATE
    cdv.setUint32(16, entryCrc, true);
    cdv.setUint32(20, comp.length, true);
    cdv.setUint32(24, rawBytes.length, true);
    cdv.setUint16(28, nameBytes.length, true);
    cdv.setUint32(42, 0, true);
    cd.set(nameBytes, 46);

    const eocd = new Uint8Array(22);
    const edv = new DataView(eocd.buffer);
    edv.setUint32(0, 0x06054b50, true);
    edv.setUint16(8, 1, true);
    edv.setUint16(10, 1, true);
    edv.setUint32(12, cd.length, true);
    edv.setUint32(16, lh.length + comp.length, true);

    const out = new Uint8Array(lh.length + comp.length + cd.length + eocd.length);
    let o = 0;
    out.set(lh, o); o += lh.length;
    out.set(comp, o); o += comp.length;
    out.set(cd, o); o += cd.length;
    out.set(eocd, o);
    return out;
  }
  const deflateZip = buildDeflateZipSingle('S5m2_V37.bin', sampleBin);
  const exDeflate = await extractStockV37BinFromFileBytes(deflateZip, 'S5m2_V37.zip', { expectedSize: sampleBin.length });
  assert.equal(exDeflate.fromZip, true);
  assert.equal(exDeflate.filename, 'S5m2_V37.bin');
  assert.deepEqual(exDeflate.bytes, sampleBin);

  console.log('  [PASS] V3.7 Pure-L1 patcher (AES-5 CBC, LZ4-HC, WebUSB Scheme 1, Scheme 2 & official .zip auto-extract)');
}

function testUpdAndLoader1Guards() {
  const sdDat = new Uint8Array(129024);
  const blocked = parseUpd(sdDat, 'SD.DAT');
  assert.equal(blocked.valid, false);
  assert.equal(blocked.blockedSecret, true);

  assert.equal(classifyLoader1H1(STOCK_LOADER1_H1_V37).status, 'stock');
  assert.equal(classifyLoader1H1(STOCK_LOADER1_H1_V37).ok, true);
  assert.equal(classifyLoader1H1('1b241c789cfd26702d33c340f25e2cafa371e745f43519d96791d76d6f7c3400').status, 'opta');
  assert.equal(classifyLoader1H1('0'.repeat(64)).ok, false);
  console.log('  [PASS] UPD loader1 h1 classification & SD.DAT secret block');
}

async function testBinaryFetcherAndZipBuilder() {
  // Missing stock-asset plugin must throw BinaryUnavailableError (never fake stub)
  await assert.rejects(
    () => fetchVerifiedStudioBinary({ filename: 'CINEA2.LMD', expectedId: 'CINEA2', distPath: '', downloadUrl: '' }),
    (err) => err instanceof BinaryUnavailableError && err.reason === 'stock-asset-local-only'
  );

  // Local override validates LMOD + LMET cleanly
  const sample = synthesizeLmdBinary({ pluginId: 'TESTMOD', version: '1.0.0', titleZh: '测试' });
  const localRes = await fetchVerifiedStudioBinary({
    filename: 'TESTMOD.LMD',
    expectedId: 'TESTMOD',
    localOverrideBytes: sample,
    expectLmod: true,
  });
  assert.equal(localRes.source, 'local-file');
  assert.equal(localRes.sha256.length, 64);

  // Pure-JS PKZIP archive builder
  const zipBytes = buildZipArchive([
    { path: 'LUMIX/LUMEN.LMD', data: sample },
    { path: 'LUMIX/MODS/LIST.TXT', data: 'SDBENCH.LMD\n' },
  ]);
  const dv = new DataView(zipBytes.buffer);
  assert.equal(dv.getUint32(0, true), 0x04034B50, 'ZIP local header signature');
  assert.equal(dv.getUint32(zipBytes.length - 22, true), 0x06054B50, 'ZIP EOCD signature');
  assert.equal(dv.getUint16(zipBytes.length - 12, true), 2, 'ZIP entry count == 2');
  console.log('  [PASS] real binary fetcher guard & PKZIP archive builder');
}

function testCameraPreviewRendering() {
  const menu = buildActiveLumenMenu(['REC_MGR', 'LUTPLUS', 'ISPCLEAN', 'SDBENCH', 'RAMDUMP'], { lang: 'zh' });
  assert.ok(menu.byCat.quality.some(r => r._plugin === 'REC_MGR'), 'REC_MGR mounted in quality');
  assert.ok(menu.byCat.quality.some(r => r._plugin === 'LUTPLUS'), 'LUTPLUS mounted in quality');
  assert.ok(menu.byCat.extensions.some(r => r._plugin === 'SDBENCH'), 'SDBENCH mounted in extensions');
  assert.ok(menu.byCat.extensions.some(r => r._plugin === 'RAMDUMP'), 'RAMDUMP mounted in extensions');
  assert.ok(menu.subpages['CORE:wifi'], 'Core STA/AP Wi-Fi subpage present');
  assert.ok(menu.subpages['CORE:status'], 'Core runtime diagnostics subpage present');

  const html = renderFullCameraPreview({
    enabledIds: ['REC_MGR', 'SDBENCH', 'RAMDUMP'],
    activeCat: 'extensions',
    activeSubKey: 'CORE:wifi',
  });
  assert.ok(html.includes('Wi-Fi (STA)') && html.includes('相机热点 (AP)'), 'STA/AP Wi-Fi mode switcher rendered');
  const mini = renderMiniCameraPreview('SDBENCH', 1, 'zh');
  assert.ok(mini.includes('lm-screen'), 'SDBENCH mini camera preview renders');
  console.log('  [PASS] 3:2 in-camera preview (SDBENCH, RAMDUMP, REC_MGR@Quality, STA/AP Wi-Fi)');
}

function testCleanBodyWizardStateAndProgression() {
  assert.equal(CLEAN_BODY_STEPS.length, 6, 'clean-body wizard has 6 chronological steps');
  assert.deepEqual(
    CLEAN_BODY_STEPS.map(s => s.id),
    ['prep', 'backup', 'build', 'write', 'flash', 'deploy'],
    'clean-body wizard enforces true chronological hardware order (build & write SD BEFORE USB sig-unlock)'
  );

  const emptyDev = createEmptyDevice();
  assert.equal(emptyDev.channel, 'none', 'default state is honest disconnected real hardware (no demo profile)');
  assert.equal(emptyDev.installed.length, 0);
  assert.equal(emptyDev.core.present, false);

  const mem = new Map();
  const mockStorage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
  };

  // Fresh browser + clean stock body -> auto-opens #/start when no explicit hash
  const safetyFresh = loadSafetyState(mockStorage);
  let wiz = loadWizardState(mockStorage);
  assert.equal(shouldAutoOpenCleanBodyWizard({ hash: '', safety: safetyFresh, wizard: wiz }), true);
  assert.equal(shouldAutoOpenCleanBodyWizard({ hash: '#/market', safety: safetyFresh, wizard: wiz }), false);
  assert.equal(shouldAutoOpenCleanBodyWizard({ hash: '#/firmware', safety: safetyFresh, wizard: wiz }), false);

  // Progression across all 6 steps
  let p = evaluateCleanBodyProgress(wiz, {});
  assert.equal(p.completedCount, 0);
  assert.equal(p.recommendedStep, 0);
  assert.equal(p.allDone, false);

  wiz = saveWizardState({ ...wiz, prepV37Checked: true, prepGearChecked: true, prepRiskChecked: true, activeStep: 1 }, mockStorage);
  assert.equal(loadWizardState(mockStorage).activeStep, 1);
  p = evaluateCleanBodyProgress(wiz, { calBackedUp: true, firmwareReady: true, firmwareOnRealSd: true, usbUnlocked: true });
  assert.equal(p.steps[0].done, true);
  assert.equal(p.steps[1].done, true);
  assert.equal(p.steps[2].done, true);
  assert.equal(p.steps[3].done, true);
  assert.equal(p.steps[4].done, false, 'USB unlock alone does not finish step 5 until user confirms camera finished flashing 3.8');
  assert.equal(p.recommendedStep, 4);

  wiz = saveWizardState({ ...wiz, cameraFlashedV38: true }, mockStorage);
  p = evaluateCleanBodyProgress(wiz, { calBackedUp: true, firmwareReady: true, firmwareOnRealSd: true, coreOnRealSd: true });
  assert.equal(p.completedCount, 6);
  assert.equal(p.allDone, true);

  // Dismissed / already-has-base / flashed-before -> does NOT hijack root landing
  const wizSkip = saveWizardState({ ...wiz, alreadyHasBase: true, dismissedLanding: true }, mockStorage);
  assert.equal(shouldAutoOpenCleanBodyWizard({ hash: '', safety: safetyFresh, wizard: wizSkip }), false);

  const safetyFlashed = recordFlashEvent({ action: 'webusb-sig-unlock', target: '04DA:2370' }, mockStorage);
  const wizReset = resetWizardState(mockStorage);
  assert.equal(wizReset.activeStep, 0);
  assert.equal(shouldAutoOpenCleanBodyWizard({ hash: '', safety: safetyFlashed, wizard: wizReset }), false);

  console.log('  [PASS] clean-body 6-step onboarding wizard state, chronological order & auto-entry rules');
}

async function main() {
  console.log('[test_studio] running Lumen Studio verification suite...');
  testRegistryHydration();
  await testWebUsbSigUnlockProtocol();
  await testDriverKitZipAndEncodings();
  testUpdAndLoader1Guards();
  testCleanBodyWizardStateAndProgression();
  await testRealSdStreamingAndManagement();
  testAuxRouting();
  await testCalibrationBackupAndSafetyState();
  await testPureL1PatcherCryptoLz4AndKeySchemes();
  await testBinaryFetcherAndZipBuilder();
  testCameraPreviewRendering();
  console.log('[test_studio] ALL TESTS PASS');
}

main().catch(err => {
  console.error('[test_studio] FAIL:', err);
  process.exit(1);
});
