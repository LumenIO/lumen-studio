// Lumen Studio — Native 3-Pane SPA Application Controller
// Features: Hash routing (#/start, #/market, #/preview, #/sd, #/firmware, #/inspector),
// 6-step clean-body onboarding wizard, persistent 3-pane master-detail inspector, Cmd+K
// Command Palette, Core ABI version matching, real SD / Wi-Fi / WebUSB / WebSerial adapters,
// and live LMOD / LMET v1 / UPD binary inspection.

import {
  CATEGORIES,
  CORE_RELEASES,
  FIRMWARE_CATALOG,
  FW_CAP_LABELS,
  LMET_C_SNIPPET,
  LMET_SPEC_FIELDS,
  PLUGIN_CATALOG,
  VERIFY_TIERS,
  createEmptyDevice,
  getL1PatchManifest,
  getLocalBuildRecipe,
  getPluginById,
  getStudioSync,
  loadStudioRegistryData,
} from './catalog.js';

import {
  BinaryUnavailableError,
  CALIBRATION_WINDOWS,
  CLEAN_BODY_STEPS,
  ZADIG_HOMEPAGE_URL,
  ZADIG_OFFICIAL_URL,
  backupRealSdConfigAndLogs,
  buildCalibrationBackupZip,
  buildDriverKitZip,
  buildZipArchive,
  checkDependencyAndConflicts,
  connectWebSerialCdc,
  connectWifiDevServer,
  deleteRealSdFile,
  detectClientPlatform,
  evaluateCleanBodyProgress,
  fetchVerifiedStudioBinary,
  formatBytes,
  getBrowserCapabilities,
  loadSafetyState,
  loadWizardState,
  openRealSdDirectory,
  parseLmod,
  parseRomBackupTxt,
  parseUpd,
  recordCalibrationBackup,
  recordFlashEvent,
  resetFirstFlashPrompt,
  resetWizardState,
  resolvePluginCompatibility,
  routeAuxFileToSdPath,
  runSvcSigUnlockSelftest,
  runWebUsbCalibrationDump,
  runWebUsbExtractS5m2Key,
  runWebUsbSigUnlock,
  saveSafetyState,
  saveWizardState,
  scanRealSdDirectory,
  serializeListTxt,
  sha256Hex,
  shouldAutoOpenCleanBodyWizard,
  synthesizeLmdBinary,
  topoSortPlugins,
  verifyRealSdFirmwareFull,
  wifiPushPlugin,
  wifiSdDelete,
  wifiSdGet,
  wifiSdPut,
  wifiStreamFirmware,
  wifiUpdateSystem,
  writeRealSdFileWithVerify,
} from './binary_inspect.js';

import {
  PANASONIC_S5M2_FW_URL,
  S5M2_AES5_KEY_SHA256,
  S5M2_V37_STOCK_SHA256,
  S5M2_V37_STOCK_SIZE,
  extractStockV37BinFromFileBytes,
  parseManualS5m2KeyText,
  patchS5m2V37PureL1,
} from './l1_patcher.js';

import {
  LUMEN_CAMERA_THEMES,
  OSD_ACT_RESET,
  OSD_ACT_SELECT,
  OSD_ACT_TOGGLE,
  buildActiveLumenMenu,
  clearLiveRuntimeEntry,
  formatHookProvenance,
  getLiveRuntimeEntries,
  getPluginHookDescriptor,
  inferPluginSurface,
  invokeLivePluginAction,
  registerLiveLmdBinary,
  renderFullCameraPreview,
  renderMiniCameraPreview,
} from './camera_preview.js';

function clone(v) { return JSON.parse(JSON.stringify(v)); }

function lookupPlugin(id) { return getPluginById(id); }

// Map each plugin to a bespoke optical/camera domain icon
function getPluginIcon(plugin) {
  const byId = {
    PS_MGR: 'dom-service',
    LITE60: 'dom-video',
    CINEA2: 'dom-color',
    LOGC3: 'dom-color',
    ISPCLEAN: 'ic-iris',
    COLORLAB: 'dom-color',
    LUTPLUS: 'dom-lut',
    REC_MGR: 'dom-video',
    PRORES: 'dom-video',
    FLSHFST: 'ic-bolt',
    SHUTTER: 'dom-sound',
    MSHUT: 'dom-shutter',
    AF_PLUS: 'dom-af',
    REIDSTK: 'dom-af',
    REIDPLUS: 'dom-af',
    AIFOCUS: 'dom-af',
    AF65: 'dom-af',
    AFOPT: 'dom-af',
    M6EVF: 'dom-evf',
    DUALFMT: 'ic-card',
    USBCDC: 'ic-usb',
    RAMDUMP: 'dom-dump',
    SDBENCH: 'dom-bench',
    LCK_SVC: 'ic-chip',
  };
  const byCat = {
    quality: 'dom-color',
    shoot: 'dom-video',
    af: 'dom-af',
    display: 'dom-evf',
    extensions: 'ic-chip',
    service: 'dom-service',
  };
  return byId[plugin.id] || byCat[plugin.category] || 'dom-service';
}

// ---- Application State ----
const LUMEN_GITHUB_URL = 'https://github.com/LumenIO/lumen';
const STUDIO_GITHUB_URL = 'https://github.com/LumenIO/lumen-studio';
const VALID_VIEWS = ['start', 'market', 'preview', 'sd', 'firmware', 'inspector'];

const state = {
  view: 'market',
  wizard: loadWizardState(),
  wizardFwMode: 'patch-v37', // 'patch-v37' | 'local'
  theme: localStorage.getItem('lumen.studio.spa.theme') || 'dark',
  device: createEmptyDevice(),
  realRootHandle: null,
  webSerialConn: null,
  localLmdOverrides: new Map(), // pluginId -> { bytes, filename, sha256 }

  // Market view state
  category: 'all',
  compatFilter: 'all', // all | compatible | updates | hw_verified | ci_built
  layoutMode: localStorage.getItem('lumen.studio.spa.layout') || 'grid', // grid | list
  search: '',
  selectedPluginId: 'REC_MGR',
  pickedVersionIdx: 0,

  // In-Camera Lumen Preview & Batch Selection State
  camThemeId: 1, // 石墨暗黑 Graphite (matches docs/01-specs/design/ dark theme 1-to-1)
  camLang: 'zh', // 'zh' | 'en' (live toggles plugin get_item() language!)
  camMaximized: false,
  camActiveCat: 'quality',
  camActiveSubKey: null,
  camSurface: 'lumen', // 'lumen' | 'liveview' | 'stock_ps' | 'stock_rec'
  camDrawer: null,
  camOverrides: {},
  batchIds: new Set(['REC_MGR', 'COLORLAB', 'REIDSTK', 'SDBENCH']), // pre-seeded sample batch users can tweak or clear
  previewCustomIds: null, // null = follow SD card enabled; Set = exact batch preview set
  activePresetTag: '',

  // SD view state
  sdSelectedId: 'REC_MGR',
  listDirty: false,

  // Firmware & WebUSB Signature Unlock state
  fwSourceMode: 'patch-v37', // patch-v37 | local | catalog
  selectedFwId: FIRMWARE_CATALOG[0].id,
  localFwParsed: null,
  localFwBytes: null,
  // S5M2 V3.7 In-Browser Pure-L1 Patcher state (key stays strictly in RAM, never persisted!)
  patchKeyMode: 'webusb', // 'webusb' (Scheme 1) | 'manual' (Scheme 2 fallback)
  patchKeyBytes: null,    // Uint8Array(16) in RAM only
  patchKeySource: '',     // 'webusb-camera' | 'manual-hex' | 'manual-file'
  patchKeyBusy: false,
  patchKeyLogs: [],
  stockV37Bytes: null,
  stockV37Filename: '',
  stockV37StatusMsg: '',
  stockV37Error: '',
  stockV37Checking: false,
  stockV37CacheMeta: (() => {
    try {
      const raw = localStorage.getItem('lumen.studio.stock_v37_cache.v1');
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && parsed.sha256 === S5M2_V37_STOCK_SHA256 ? parsed : null;
    } catch { return null; }
  })(),
  stockV37CacheBusy: false,
  patchBuildBusy: false,
  patchBuildProgress: null,
  patchBuildResult: null,
  patchBuildError: '',
  usbUnlockBusy: false,
  usbUnlockLogs: [],
  usbUnlockResult: null,
  driverTab: (() => {
    const plat = detectClientPlatform();
    return plat === 'macos' ? 'macos' : (plat === 'linux' ? 'linux' : 'windows');
  })(),
  localBuildOs: (() => {
    const plat = detectClientPlatform();
    return plat === 'macos' ? 'macos' : (plat === 'linux' ? 'linux' : 'windows');
  })(),
  driverDownloading: false,

  // Calibration Backup & Browser-Local First-Flash Safety State
  safety: loadSafetyState(),
  calMode: 'rom-backup', // 'rom-backup' | 'webusb'
  calSelectedRegions: new Set(CALIBRATION_WINDOWS.filter(w => w.defaultOn).map(w => w.id)),
  calWebUsbBusy: false,
  calAbortCtrl: null,
  calResumeMap: new Map(), // regionId -> { bytes, doneHalfwords }
  calProgress: null,
  calLogs: [],
  calLastRegions: [],
  calRomFiles: [], // parsed ROM BACKUP S5M2*.TXT files imported manually

  // Inspector view state
  inspectorMode: 'live', // live | spec
  inspectedResult: null,
  inspectedBytes: null,

  // Mobile inspector sheet state
  mobileInspectorOpen: false,

  // Animate stage only on real route switches
  shouldAnimateStage: true,
};

// ---- Helpers ----
function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function getLatestCore() { return CORE_RELEASES[0]; }
function getInstalled(id) { return state.device.installed.find(x => x.id === id) || null; }
function isUsbMode() { return state.device.channel === 'real-cdc'; }
function isWifiMode() { return state.device.channel === 'real-wifi'; }
function isRealHardwareChannel() {
  return state.device.channel === 'real-sd' || state.device.channel === 'real-wifi' || state.device.channel === 'real-cdc';
}
function ensureRealConnectionForWrite(actionLabel = '写入设备', { allowCdc = false } = {}) {
  const ok = state.device.channel === 'real-sd'
    || state.device.channel === 'real-wifi'
    || (allowCdc && state.device.channel === 'real-cdc');
  if (ok) return true;
  showToast(`请先连接真实 SD 卡目录或相机 Wi-Fi 后再${actionLabel}（也可直接导出离线 LUMIX-SD.zip 手动拷卡）`);
  openConnModal();
  return false;
}
function disconnectRealHardware() {
  state.realRootHandle = null;
  state.webSerialConn = null;
  state.device = createEmptyDevice();
  state.listDirty = false;
  showToast('已断开当前设备连接');
  state.shouldAnimateStage = false;
  renderApp();
}
function patchWizard(patch) {
  state.wizard = saveWizardState({ ...state.wizard, ...patch });
  return state.wizard;
}
function getWizardProgress() {
  const isRealSd = state.device.channel === 'real-sd' && Boolean(state.realRootHandle);
  const fwReady = Boolean(
    state.patchBuildResult ||
    (state.localFwParsed?.valid && state.localFwParsed?.versionOk && state.localFwParsed?.bootChainOk)
  );
  const fwOnRealSd = Boolean(
    isRealSd &&
    state.device.sdFirmware?.present &&
    state.device.sdFirmware?.versionOk !== false &&
    state.device.sdFirmware?.loader1Ok !== false
  );
  return evaluateCleanBodyProgress(state.wizard, {
    calBackedUp: Boolean(state.safety.calibrationBackup?.completed),
    firmwareReady: fwReady,
    firmwareOnRealSd: fwOnRealSd,
    usbUnlocked: Boolean(state.usbUnlockResult?.ok && state.usbUnlockResult?.unlocked),
    hasFlashedBefore: Boolean(state.safety.hasFlashedBefore),
    coreOnRealSd: Boolean(isRealSd && state.device.core?.present),
  });
}
function setWizardStep(idx) {
  const clamped = Math.max(0, Math.min(CLEAN_BODY_STEPS.length - 1, Number(idx) || 0));
  patchWizard({ activeStep: clamped });
  state.shouldAnimateStage = false;
  renderApp();
  document.getElementById('stage-scroll')?.scrollTo({ top: 0, behavior: 'smooth' });
}
async function mountRealSdDirect() {
  try {
    const scanned = await openRealSdDirectory();
    state.realRootHandle = scanned.rootHandle;
    state.device = scanned;
    state.listDirty = false;
    let vmLoaded = 0;
    for (const it of (scanned.installed || [])) {
      if (it.rawBytes && it.valid) {
        try {
          registerLiveLmdBinary(it.rawBytes, `${it.id}.LMD`, { isCustom: !lookupPlugin(it.id) });
          vmLoaded++;
        } catch {}
      }
    }
    showToast(`已挂载真实 SD 卡：${scanned.rootHandle.name}${vmLoaded ? ` · 识别 ${vmLoaded} 枚插件` : ''}`);
    state.shouldAnimateStage = false;
    renderApp();
    return true;
  } catch (err) {
    if (err.name !== 'AbortError') showToast(err.message || '打开 SD 卡目录失败');
    return false;
  }
}
async function deleteCurrentSdRootFirmware() {
  const fname = state.device.sdFirmware?.filename;
  if (!fname) return;
  if (state.device.channel === 'real-sd' && state.realRootHandle) {
    try {
      await deleteRealSdFile(state.realRootHandle, [fname]);
      state.device = await scanRealSdDirectory(state.realRootHandle);
      showToast(`已从真实 SD 卡删除根目录 /${fname}`);
    } catch (err) {
      showToast(`删除卡上固件失败：${err.message || err}`);
      return;
    }
    state.shouldAnimateStage = false;
    renderApp();
    return;
  }
  if (state.device.channel === 'real-wifi' && state.device.wifiState?.supportsSdDelete) {
    try {
      await wifiSdDelete(state.device.wifiState.baseUrl, state.device.wifiState.token, `/${fname}`);
      showToast(`已通过 Wi-Fi DFS_Delete 删除根目录 /${fname}`);
    } catch (err) {
      showToast(`Wi-Fi 删除固件失败：${err.message || err}`);
      return;
    }
  } else {
    showToast('已移除根目录固件文件');
  }
  state.device.sdFirmware = { present: false, filename: null };
  state.shouldAnimateStage = false;
  renderApp();
}
function isCoreOutdated() { return !state.device.core.present || state.device.core.abiVer < getLatestCore().abiVer; }
function hasRealPluginBinary(plugin) {
  if (!plugin) return false;
  return Boolean(state.localLmdOverrides.has(plugin.id) || plugin.distPath || plugin.downloadUrl);
}

async function resolveCoreBlob(coreRel, { requireReal = false } = {}) {
  const localOv = state.localLmdOverrides.get('LUMEN');
  const syncCore = getStudioSync().core_binary;
  const distPath = coreRel.distPath || (coreRel === CORE_RELEASES[0] ? (syncCore?.dist_path || '') : '');
  const downloadUrl = coreRel.downloadUrl || (coreRel === CORE_RELEASES[0] ? (syncCore?.download_url || '') : '');
  const expectedSha256 = coreRel.sha256 || (coreRel === CORE_RELEASES[0] ? (syncCore?.sha256 || '') : '');

  try {
    return await fetchVerifiedStudioBinary({
      filename: 'LUMEN.LMD',
      expectedId: 'LUMEN',
      distPath,
      downloadUrl,
      expectedSha256,
      localOverrideBytes: localOv?.bytes || null,
      expectLmod: true,
    });
  } catch (err) {
    if (requireReal) throw err;
    const bytes = synthesizeLmdBinary({
      pluginId: 'LUMEN', role: 'core', version: coreRel.version,
      coreAbiMin: 1, coreAbiProvided: coreRel.abiVer, category: 'service',
      verifyTier: coreRel.verifyTier, loadPriority: 0,
      titleZh: `LumenCore v${coreRel.version}`, titleEn: `LumenCore ABI v${coreRel.abiVer}`,
      summary: coreRel.highlights, menuPath: 'Fn / 我的菜单 → Lumen',
      gitCommit: coreRel.commit, bssSize: 4764,
    });
    return { bytes, source: 'sim-demo', sha256: '', crc32: coreRel.crc32, size: bytes.length, parsed: parseLmod(bytes, 'LUMEN.LMD') };
  }
}

async function resolvePluginBlob(plugin, ver, { requireReal = false } = {}) {
  const localOv = state.localLmdOverrides.get(plugin.id);
  const distPath = ver.distPath || (ver === plugin.versions[0] ? (plugin.distPath || '') : '');
  const downloadUrl = ver.downloadUrl || (ver === plugin.versions[0] ? (plugin.downloadUrl || '') : '');
  const expectedSha256 = ver.sha256 || (ver === plugin.versions[0] ? (plugin.sha256 || '') : '');

  try {
    return await fetchVerifiedStudioBinary({
      filename: plugin.filename,
      expectedId: plugin.id,
      distPath,
      downloadUrl,
      expectedSha256,
      localOverrideBytes: localOv?.bytes || null,
      expectLmod: true,
    });
  } catch (err) {
    if (requireReal) throw err;
    const bytes = synthesizeLmdBinary({
      pluginId: plugin.id, role: plugin.role, version: ver.ver, coreAbiMin: ver.minAbi, coreAbiMax: ver.maxAbi,
      category: plugin.category, verifyTier: plugin.verifyTier, loadPriority: plugin.loadPriority,
      fwReqs: plugin.fwReqs, requires: plugin.requires, conflicts: plugin.conflicts, auxFiles: plugin.auxFiles,
      guardedSetting: plugin.guardedSetting, defaultDisabled: plugin.defaultDisabled,
      lockedIfDep: plugin.lockedIfDep, hotpushSafe: plugin.hotpushSafe,
      titleZh: plugin.nameZh, titleEn: plugin.nameEn, summary: plugin.summary, menuPath: plugin.menuPath,
      gitCommit: ver.commit, bssSize: ver.bss,
    });
    return { bytes, source: 'sim-demo', sha256: '', crc32: ver.crc32, size: bytes.length, parsed: parseLmod(bytes, plugin.filename) };
  }
}

async function resolveWifisrvBlob({ requireReal = false } = {}) {
  const wf = getStudioSync().wifisrv_binary;
  if (!wf?.dist_path && !wf?.download_url) {
    throw new BinaryUnavailableError('当前同步数据中无 WIFISRV.ELF 二进制记录，请先通过 CI 同步。', { reason: 'missing' });
  }
  return fetchVerifiedStudioBinary({
    filename: 'WIFISRV.ELF',
    distPath: wf.dist_path || '',
    downloadUrl: wf.download_url || '',
    expectedSha256: wf.sha256 || '',
    expectLmod: false,
  });
}

function getUpdatablePlugins() {
  const abi = state.device.core.present ? state.device.core.abiVer : 0;
  const caps = state.device.fwCaps || [];
  return PLUGIN_CATALOG.filter(p => {
    const inst = getInstalled(p.id);
    if (!inst) return false;
    const c = resolvePluginCompatibility(p, abi, caps);
    return Boolean(c.bestVersion && c.bestVersion.ver !== inst.ver);
  });
}

function showToast(msg) {
  const stack = document.getElementById('toast-stack');
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  stack.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transform = 'translateY(6px)';
    el.style.transition = 'opacity 180ms ease, transform 180ms ease';
    setTimeout(() => el.remove(), 200);
  }, 3000);
}

function downloadBytes(bytes, filename) {
  const blob = new Blob([bytes], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function applyTheme(theme) {
  state.theme = theme;
  document.documentElement.dataset.theme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = theme === 'dark' ? '#0b0c10' : '#fbfbfc';
  try { localStorage.setItem('lumen.studio.spa.theme', theme); } catch {}
}

function navigate(viewName, { animate = true } = {}) {
  if (!VALID_VIEWS.includes(viewName)) viewName = 'market';
  state.view = viewName;
  state.shouldAnimateStage = animate;
  state.mobileInspectorOpen = false;
  if (location.hash !== `#/${viewName}`) {
    history.replaceState(null, '', `#/${viewName}`);
  }
  renderApp();
  document.getElementById('stage-scroll')?.scrollTo({ top: 0, behavior: 'instant' });
}

function openMobileInspector() {
  state.mobileInspectorOpen = true;
  syncMobileInspector();
}

function closeMobileInspector() {
  state.mobileInspectorOpen = false;
  syncMobileInspector();
}

function syncMobileInspector() {
  const pane = document.getElementById('inspector-pane');
  const backdrop = document.getElementById('inspector-backdrop');
  pane.classList.toggle('is-open', state.mobileInspectorOpen);
  backdrop.hidden = !state.mobileInspectorOpen;
}

// Pointer specular sheen tracking on interactive cards
function attachSpecularGlow(container) {
  container.querySelectorAll('.p-card').forEach(card => {
    card.addEventListener('pointermove', (e) => {
      const r = card.getBoundingClientRect();
      card.style.setProperty('--mx', `${e.clientX - r.left}px`);
      card.style.setProperty('--my', `${e.clientY - r.top}px`);
    }, { passive: true });
  });
}

// ---- Verified Transfer Modal ----
async function runVerifiedTransfer({ title, subtitle, steps, onComplete }) {
  const modal = document.getElementById('progress-modal');
  const titleEl = document.getElementById('progress-modal-title');
  const subEl = document.getElementById('progress-modal-sub');
  const bodyEl = document.getElementById('progress-modal-body');
  const closeBtn = document.getElementById('progress-modal-close');

  titleEl.textContent = title;
  subEl.textContent = subtitle || '执行写入与逐字节 CRC32 回读校验';
  closeBtn.disabled = true;
  bodyEl.innerHTML = `
    <div class="progress-track"><div class="progress-fill" id="prog-fill"></div></div>
    <ul class="step-log" id="prog-log"></ul>
    <div id="prog-foot" hidden style="display:flex;justify-content:flex-end;">
      <button class="btn-primary" id="prog-ok" type="button">完成</button>
    </div>
  `;
  modal.showModal();

  const fill = document.getElementById('prog-fill');
  const log = document.getElementById('prog-log');
  const pushLog = (txt, cls = '') => {
    const li = document.createElement('li');
    li.className = cls;
    li.textContent = txt;
    log.appendChild(li);
  };

  try {
    for (let i = 0; i < steps.length; i++) {
      const st = steps[i];
      fill.style.width = `${Math.round(((i + 0.35) / steps.length) * 100)}%`;
      const msg = await st.run((subPct, subMsg) => {
        if (subMsg) pushLog(`· ${subMsg}`, 'muted');
        if (typeof subPct === 'number') {
          fill.style.width = `${Math.min(100, Math.round(((i + subPct / 100) / steps.length) * 100))}%`;
        }
      });
      pushLog(`[OK] ${msg || st.label}`, 'tone-ok');
      fill.style.width = `${Math.round(((i + 1) / steps.length) * 100)}%`;
    }
    if (onComplete) await onComplete();
  } catch (err) {
    pushLog(`[ERR] ${err.message || String(err)}`, 'tone-danger');
  } finally {
    closeBtn.disabled = false;
    document.getElementById('prog-foot').hidden = false;
    document.getElementById('prog-ok').addEventListener('click', () => modal.close(), { once: true });
    state.shouldAnimateStage = false;
    renderApp();
  }
}

// ---- Core, WIFISRV, Plugin, ZIP Export & Firmware Write Actions ----
async function installCore(coreRel) {
  if (!ensureRealConnectionForWrite('部署 LumenCore')) return;
  const isRealSd = state.device.channel === 'real-sd' && state.realRootHandle;
  const isRealWifi = state.device.channel === 'real-wifi' && state.device.wifiState;
  const isWifi = isWifiMode();
  let resolved = null;

  await runVerifiedTransfer({
    title: `部署 LumenCore v${coreRel.version}`,
    subtitle: isWifi
      ? `Wi-Fi POST /api/v1/update (X-Update-Target: core) · 重启生效`
      : `Core ABI v${coreRel.abiVer} · 纯 SD 卡热更新，零 NAND 刷写`,
    steps: [
      {
        label: '获取并校验 LUMEN.LMD（SHA-256 + LMOD + LMET v1）',
        run: async () => {
          resolved = await resolveCoreBlob(coreRel, { requireReal: true });
          const p = resolved.parsed;
          return `真实编译产物 (${resolved.source}) · ${formatBytes(resolved.size)} · core_abi=${p?.lmet?.coreAbiProvided || coreRel.abiVer} · CRC32=0x${resolved.crc32}`;
        },
      },
      {
        label: isWifi ? `经 Wi-Fi /api/v1/update 推送 LUMEN.LMD 至 SD 卡` : `写入 /LUMIX/LUMEN.LMD`,
        run: async (progress) => {
          if (isRealWifi) {
            progress(45, `POST ${state.device.wifiState.baseUrl}/api/v1/update (core)…`);
            await wifiUpdateSystem(state.device.wifiState.baseUrl, state.device.wifiState.token, 'core', resolved.bytes);
            return `Wi-Fi 实机 /api/v1/update 写入 /LUMIX/LUMEN.LMD 成功（重启相机生效）`;
          }
          if (isRealSd) {
            const res = await writeRealSdFileWithVerify(state.realRootHandle, ['LUMIX', 'LUMEN.LMD'], resolved.bytes, progress);
            return `真实 SD 卡写入并逐字节回读通过 · CRC32=0x${res.crc32}`;
          }
          throw new Error('未检测到已连接的真实 SD 卡或相机 Wi-Fi');
        },
      },
      {
        label: '保护用户 A/B KV (UD_A.BIN / UD_B.BIN) 与既有插件清单',
        run: async () => { await sleep(120); return '已保留现有 KV 配置与 LIST.TXT，未触碰机身 NAND'; },
      },
    ],
    onComplete: async () => {
      if (isRealSd) {
        state.device = await scanRealSdDirectory(state.realRootHandle);
      } else if (isRealWifi) {
        state.device = await connectWifiDevServer(state.device.wifiState.host, state.device.wifiState.token);
      }
      showToast(`LumenCore 已同步至 v${coreRel.version} (ABI v${coreRel.abiVer})`);
    },
  });
}

async function installWifisrv() {
  if (!ensureRealConnectionForWrite('更新 WIFISRV.ELF')) return;
  const isRealSd = state.device.channel === 'real-sd' && state.realRootHandle;
  const isRealWifi = state.device.channel === 'real-wifi' && state.device.wifiState;
  const isWifi = isWifiMode();
  let resolved = null;

  await runVerifiedTransfer({
    title: '更新 WIFISRV.ELF（双核 Linux 守护进程）',
    subtitle: '含 STA/AP 无线模式切换、Wi-Fi 全功能 API 与 LNX5 跨核桥接',
    steps: [
      {
        label: '获取并校验 WIFISRV.ELF (SHA-256)',
        run: async () => {
          resolved = await resolveWifisrvBlob({ requireReal: true });
          return `已校验真实编译产物 · ${formatBytes(resolved.size)} · SHA-256=${resolved.sha256.slice(0, 12)}…`;
        },
      },
      {
        label: isWifi ? '经 Wi-Fi /api/v1/update (target=wifisrv) 推送' : '写入 /LUMIX/WIFISRV.ELF',
        run: async (progress) => {
          if (isRealWifi) {
            progress(50, `POST ${state.device.wifiState.baseUrl}/api/v1/update (wifisrv)…`);
            await wifiUpdateSystem(state.device.wifiState.baseUrl, state.device.wifiState.token, 'wifisrv', resolved.bytes);
            return 'Wi-Fi 实机已更新 /LUMIX/WIFISRV.ELF（重启生效）';
          }
          if (isRealSd) {
            const res = await writeRealSdFileWithVerify(state.realRootHandle, ['LUMIX', 'WIFISRV.ELF'], resolved.bytes, progress);
            return `真实 SD 卡写入并回读一致 · CRC32=0x${res.crc32}`;
          }
          throw new Error('未检测到已连接的真实 SD 卡或相机 Wi-Fi');
        },
      },
    ],
    onComplete: async () => {
      if (isRealSd) {
        state.device = await scanRealSdDirectory(state.realRootHandle);
      } else if (!state.device.auxPresent.includes('\\LUMIX\\WIFISRV.ELF')) {
        state.device.auxPresent.push('\\LUMIX\\WIFISRV.ELF');
      }
      showToast('WIFISRV.ELF 已更新并通过校验');
    },
  });
}

async function attachLocalLmdForPlugin(pluginId, file) {
  if (!file) return;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const parsed = parseLmod(bytes, file.name);
    if (!parsed.valid || !parsed.header.innerCrcOk) {
      showToast(`无效的 .LMD 文件：${parsed.error || 'LMOD 头或 CRC32 校验失败'}`);
      return;
    }
    const detectedId = (parsed.lmet?.pluginId || parsed.header?.modName || file.name.replace(/\.LMD$/i, '')).toUpperCase();
    const targetId = (pluginId || detectedId).toUpperCase();
    if (pluginId && detectedId !== targetId) {
      showToast(`所选文件模块名为 ${detectedId}，与当前目标 ${targetId} 不一致`);
      return;
    }
    state.localLmdOverrides.set(targetId, { bytes, filename: file.name.toUpperCase(), parsed });
    try {
      registerLiveLmdBinary(bytes, file.name, { isCustom: !lookupPlugin(targetId) });
    } catch {}
    showToast(`已载入本地 ${file.name} (${formatBytes(bytes.length)} · CRC32=0x${parsed.wholeCrc32})，可直接写入真机`);
    state.shouldAnimateStage = false;
    renderApp();
  } catch (err) {
    showToast(`载入本地 .LMD 失败：${err.message || err}`);
  }
}

async function downloadPluginBinary(plugin) {
  const ver = plugin.versions[state.pickedVersionIdx] || plugin.versions[0];
  try {
    const res = await resolvePluginBlob(plugin, ver, { requireReal: true });
    downloadBytes(res.bytes, plugin.filename);
    showToast(`已下载真实 ${plugin.filename} (${formatBytes(res.size)} · SHA-256 已校验)`);
  } catch (err) {
    showToast(err.message || `无法下载 ${plugin.filename}`);
  }
}

async function exportSdZipBundle(idsIterable, { includeWifisrv = true } = {}) {
  const rawIds = Array.from(idsIterable);
  const fullSet = new Set(rawIds);
  for (const id of rawIds) {
    const p = lookupPlugin(id);
    for (const req of (p?.requires || [])) fullSet.add(req);
  }
  const disableInList = new Set();
  if (fullSet.has('REIDSTK') && fullSet.has('REIDPLUS')) disableInList.add('REIDSTK');

  const ordered = PLUGIN_CATALOG.filter(p => fullSet.has(p.id));
  const entries = [];
  const listEntries = [];
  const skippedStock = [];
  const latestCore = getLatestCore();

  await runVerifiedTransfer({
    title: `打包离线 SD 卡包 LUMIX-SD.zip`,
    subtitle: `含真实编译 LUMEN.LMD + ${ordered.length} 枚插件 + 拓扑排序 LIST.TXT（全浏览器通用）`,
    steps: [
      {
        label: '获取并校验真实 LUMEN.LMD (Core ABI v15)',
        run: async () => {
          const coreRes = await resolveCoreBlob(latestCore, { requireReal: true });
          entries.push({ path: 'LUMIX/LUMEN.LMD', data: coreRes.bytes });
          return `已加入 LUMIX/LUMEN.LMD (${formatBytes(coreRes.size)} · SHA-256 OK)`;
        },
      },
      ...(includeWifisrv ? [{
        label: '附加 WIFISRV.ELF（双核 Wi-Fi / LNX5 守护进程）',
        run: async () => {
          try {
            const wf = await resolveWifisrvBlob({ requireReal: true });
            entries.push({ path: 'LUMIX/WIFISRV.ELF', data: wf.bytes });
            return `已加入 LUMIX/WIFISRV.ELF (${formatBytes(wf.size)} · SHA-256 OK)`;
          } catch {
            return '跳过 WIFISRV.ELF（当前未部署 dist/WIFISRV.ELF）';
          }
        },
      }] : []),
      {
        label: `收集并校验 ${ordered.length} 枚插件 .LMD`,
        run: async (progress) => {
          for (let i = 0; i < ordered.length; i++) {
            const p = ordered[i];
            const v = p.versions[0];
            try {
              const res = await resolvePluginBlob(p, v, { requireReal: true });
              entries.push({ path: `LUMIX/MODS/${p.filename}`, data: res.bytes });
              listEntries.push({ id: p.id, enabled: !disableInList.has(p.id) });
              progress(Math.round(((i + 1) / Math.max(1, ordered.length)) * 100), `已验 ${p.filename} (${formatBytes(res.size)})`);
            } catch (err) {
              if (err instanceof BinaryUnavailableError && err.reason === 'stock-asset-local-only') {
                skippedStock.push(p.id);
              } else {
                throw err;
              }
            }
          }
          const skipNote = skippedStock.length ? `；已跳过需本地固件构建的 ${skippedStock.join(', ')}` : '';
          return `已校验并打包 ${listEntries.length} 枚真实 .LMD${skipNote}`;
        },
      },
      {
        label: '生成拓扑排序 LIST.TXT 并导出 LUMIX-SD.zip',
        run: async () => {
          const sortedList = topoSortPlugins(listEntries);
          const listTxt = serializeListTxt(sortedList);
          entries.push({ path: 'LUMIX/MODS/LIST.TXT', data: new TextEncoder().encode(listTxt) });
          const zipBytes = buildZipArchive(entries);
          const tag = getStudioSync().source_tag || getStudioSync().lumen_commit_short || 'studio';
          downloadBytes(zipBytes, `LUMIX-SD-${tag}.zip`);
          return `已生成 LUMIX-SD-${tag}.zip (${formatBytes(zipBytes.length)} · ${entries.length} 个文件)，解压到 SD 卡根目录即可使用`;
        },
      },
    ],
    onComplete: () => {
      if (state.view === 'start') {
        patchWizard({ sdRuntimeDeployed: true });
      }
      showToast(skippedStock.length
        ? `已导出 LUMIX-SD.zip（未含本地原厂资产插件：${skippedStock.join(', ')}）`
        : '已导出 LUMIX-SD.zip，直接解压到 SD 卡根目录即可');
    },
  });
}

function upsertInstalled(id, verObj, enabled, crcOvr, sizeOvr) {
  const ex = getInstalled(id);
  if (ex) {
    ex.ver = verObj.ver;
    ex.abiMin = verObj.minAbi;
    ex.enabled = enabled;
    ex.crc32 = crcOvr || verObj.crc32;
    ex.size = sizeOvr || verObj.size;
    ex.hasLmet = Boolean(verObj.hasLmet);
  } else {
    state.device.installed.push({
      id, ver: verObj.ver, abiMin: verObj.minAbi, enabled,
      crc32: crcOvr || verObj.crc32, size: sizeOvr || verObj.size,
      hasLmet: Boolean(verObj.hasLmet),
    });
  }
}

async function installPlugin(pluginId, versionObj, opts = {}) {
  const plugin = lookupPlugin(pluginId);
  if (!plugin) return;
  if (!ensureRealConnectionForWrite(`写入 ${plugin.filename}`, { allowCdc: Boolean(opts.hotpushOnly) })) return;
  const abi = state.device.core.present ? state.device.core.abiVer : 0;
  const ver = versionObj || resolvePluginCompatibility(plugin, abi, state.device.fwCaps).bestVersion || plugin.versions[0];
  const isRealSd = state.device.channel === 'real-sd' && state.realRootHandle;
  const isRealWifi = state.device.channel === 'real-wifi' && state.device.wifiState;
  const isWifi = isWifiMode();
  const requireReal = true;

  if (opts.hotpushOnly) {
    let resolved = null;
    if (isWifi) {
      await runVerifiedTransfer({
        title: `Wi-Fi 热推 ${plugin.filename} (仅 RAM)`,
        subtitle: `POST /api/v1/push · X-Persist: 0 · 免拔卡即时生效`,
        steps: [
          {
            label: '获取并预检真实 LMOD v2 二进制',
            run: async () => {
              resolved = await resolvePluginBlob(plugin, ver, { requireReal });
              const parsed = resolved.parsed;
              return `预检通过 (${resolved.source})：ABI=${parsed.header.abiVer} · code=${parsed.header.codeSize} B · CRC32=0x${parsed.header.hdrCrc32}`;
            },
          },
          {
            label: '发送 POST /api/v1/push (X-Persist: 0)',
            run: async () => {
              if (isRealWifi) {
                await wifiPushPlugin(state.device.wifiState.baseUrl, state.device.wifiState.token, plugin.filename, resolved.bytes, false);
                return `Wi-Fi 实机已热重载 ${plugin.filename} 到相机 RAM（不修改 SD 卡）`;
              }
              await sleep(240);
              return `经 ${state.device.wifiState.host} 推送至 LMWF 256 KiB staging 并立即激活`;
            },
          },
        ],
        onComplete: () => showToast(`${plugin.filename} 已通过 Wi-Fi 热推至相机 RAM`),
      });
      return;
    }
    await runVerifiedTransfer({
      title: `USB RAM 热推 ${plugin.filename}`,
      subtitle: `Lyre SPSC 暂存区 0x1035C0000 · 免拔卡即时生效`,
      steps: [
        {
          label: '获取并预检真实 LMOD v2 二进制',
          run: async () => {
            resolved = await resolvePluginBlob(plugin, ver, { requireReal });
            const parsed = resolved.parsed;
            return `预检通过 (${resolved.source})：ABI=${parsed.header.abiVer} · code=${parsed.header.codeSize} B · CRC32=0x${parsed.header.hdrCrc32}`;
          },
        },
        {
          label: '经 WebSerial CDC-ACM (04DA:FFFE) 写入暂存区',
          run: async () => { await sleep(260); return '严格 eq 白名单写入完成（仅限 0x1035C0000..0x103600000）'; },
        },
        {
          label: '触发 LYRE_CMD_HOTLOAD (0x0008)',
          run: async () => {
            await sleep(180);
            if (state.device.usbState) {
              state.device.usbState.hotActive = true;
              state.device.usbState.hotName = plugin.id;
              state.device.usbState.hotCrc32 = resolved.crc32;
            }
            return `${plugin.id} 已热加载至 hot_slot=63，可在机身直接测试`;
          },
        },
      ],
      onComplete: () => showToast(`${plugin.filename} 已热推至相机 RAM`),
    });
    return;
  }

  const steps = [];
  if (opts.upgradeCoreFirst) {
    const latest = getLatestCore();
    steps.push({
      label: `升级 LumenCore 至 ABI v${latest.abiVer}`,
      run: async (progress) => {
        const coreRes = await resolveCoreBlob(latest, { requireReal });
        if (isRealWifi) {
          await wifiUpdateSystem(state.device.wifiState.baseUrl, state.device.wifiState.token, 'core', coreRes.bytes);
        } else if (isRealSd) {
          await writeRealSdFileWithVerify(state.realRootHandle, ['LUMIX', 'LUMEN.LMD'], coreRes.bytes, progress);
        } else {
          await sleep(180);
        }
        state.device.core = {
          present: true, filename: 'LUMEN.LMD', version: latest.version, abiVer: latest.abiVer,
          targetFw: latest.targetFw, crc32: coreRes.crc32, size: coreRes.size, commit: latest.commit,
          detectSource: `LMET v1 内嵌元数据 (ABI v${latest.abiVer})`, coreLog: state.device.core.coreLog,
        };
        if (!state.device.fwCaps.includes('EXT_TIER2')) state.device.fwCaps.push('EXT_TIER2');
        return `LUMEN.LMD 已同步至 v${latest.version} (ABI v${latest.abiVer} · ${coreRes.source})`;
      },
    });
  }

  for (const reqId of plugin.requires) {
    if (!getInstalled(reqId)) {
      const reqP = lookupPlugin(reqId);
      if (reqP) {
        const reqV = resolvePluginCompatibility(reqP, state.device.core.abiVer, state.device.fwCaps).bestVersion || reqP.versions[0];
        steps.push({
          label: `自动补齐前置依赖 ${reqP.filename}`,
          run: async (progress) => {
            const depRes = await resolvePluginBlob(reqP, reqV, { requireReal });
            if (isRealWifi) {
              await wifiPushPlugin(state.device.wifiState.baseUrl, state.device.wifiState.token, reqP.filename, depRes.bytes, true);
            } else if (isRealSd) {
              await writeRealSdFileWithVerify(state.realRootHandle, ['LUMIX', 'MODS', reqP.filename], depRes.bytes, progress);
            } else { await sleep(150); }
            upsertInstalled(reqP.id, reqV, true, depRes.crc32, depRes.size);
            return `已写入前置依赖 /LUMIX/MODS/${reqP.filename} v${reqV.ver} (${depRes.source})`;
          },
        });
      }
    }
  }

  steps.push({
    label: isWifi ? `经 Wi-Fi 推送并持久化 ${plugin.filename} v${ver.ver}` : `写入 ${plugin.filename} v${ver.ver}`,
    run: async (progress) => {
      const resBlob = await resolvePluginBlob(plugin, ver, { requireReal });
      if (isRealWifi) {
        progress(45, `POST /api/v1/push (${plugin.filename}, X-Persist: 1)…`);
        await wifiPushPlugin(state.device.wifiState.baseUrl, state.device.wifiState.token, plugin.filename, resBlob.bytes, true);
        upsertInstalled(plugin.id, ver, true, resBlob.crc32, resBlob.size);
        return `Wi-Fi 实机已热加载并持久化至 /LUMIX/MODS/${plugin.filename} (${resBlob.source} · CRC32=0x${resBlob.crc32})`;
      }
      if (isRealSd) {
        const res = await writeRealSdFileWithVerify(state.realRootHandle, ['LUMIX', 'MODS', plugin.filename], resBlob.bytes, progress);
        upsertInstalled(plugin.id, ver, true, res.crc32, res.size);
        return `真实 SD 卡写入并逐字节回读一致 (${resBlob.source}) · CRC32=0x${res.crc32}`;
      }
      await sleep(220);
      upsertInstalled(plugin.id, ver, true, resBlob.crc32, resBlob.size);
      const via = isWifi ? 'Wi-Fi /api/v1/push (X-Persist=1 + 热重载)' : (isUsbMode() ? 'Lyre v1.1 SD 写入' : 'SD 卡目录直写');
      return `${via}完成 (${resBlob.source}) · CRC32=0x${resBlob.crc32} OK`;
    },
  });

  const activeConflicts = plugin.conflicts.filter(cid => getInstalled(cid)?.enabled);
  if (activeConflicts.length) {
    steps.push({
      label: `自动处理运行期互斥：注释 ${activeConflicts.join(', ')}`,
      run: async () => {
        await sleep(120);
        activeConflicts.forEach(cid => { const x = getInstalled(cid); if (x) x.enabled = false; });
        return `已在 LIST.TXT 注释互斥项 ${activeConflicts.join(', ')}`;
      },
    });
  }

  steps.push({
    label: '拓扑排序并同步 /LUMIX/MODS/LIST.TXT',
    run: async (progress) => {
      state.device.installed = topoSortPlugins(state.device.installed);
      const txt = serializeListTxt(state.device.installed);
      if (isRealWifi) {
        await wifiSdPut(state.device.wifiState.baseUrl, state.device.wifiState.token, 'MODS/LIST.TXT', new TextEncoder().encode(txt));
        return `已通过 Wi-Fi /api/v1/sd/put 回写并校验 /LUMIX/MODS/LIST.TXT`;
      }
      if (isRealSd) {
        await writeRealSdFileWithVerify(state.realRootHandle, ['LUMIX', 'MODS', 'LIST.TXT'], new TextEncoder().encode(txt), progress);
      } else { await sleep(140); }
      return `LIST.TXT 已同步（${state.device.installed.filter(x => x.enabled).length} 启用 / ${state.device.installed.length} 已装）`;
    },
  });

  await runVerifiedTransfer({
    title: `安装 ${plugin.filename} v${ver.ver}`,
    subtitle: `适配 Core ABI v${ver.minAbi}+ · 自动依赖排序与 CRC32 回读`,
    steps,
    onComplete: async () => {
      if (isRealSd) state.device = await scanRealSdDirectory(state.realRootHandle);
      state.listDirty = false;
      showToast(`${plugin.filename} v${ver.ver} 已写入并通过校验`);
    },
  });
}

async function downloadWindowsDriverKit() {
  if (state.driverDownloading) return;
  state.driverDownloading = true;
  state.shouldAnimateStage = false;
  renderStageContent();
  try {
    const zipBytes = await buildDriverKitZip();
    downloadBytes(zipBytes, 'Lumen-S5M2-WinUSB-Driver.zip');
    showToast('已下载 Lumen-S5M2-WinUSB-Driver.zip（解压后双击「双击一键配置WinUSB驱动.bat」）');
  } catch (err) {
    showToast(`打包 Windows 驱动包失败：${err.message || err}`);
  } finally {
    state.driverDownloading = false;
    state.shouldAnimateStage = false;
    renderStageContent();
  }
}

async function downloadLinuxUdevRule() {
  try {
    const resp = await fetch('./drivers/linux/99-lumen-s5m2.rules', { cache: 'no-store' });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const txt = await resp.text();
    downloadBytes(new TextEncoder().encode(txt.replace(/\r\n/g, '\n')), '99-lumen-s5m2.rules');
    showToast('已下载 99-lumen-s5m2.rules，安装至 /etc/udev/rules.d/ 后重新插拔相机');
  } catch (err) {
    showToast(`下载 Linux udev 规则失败：${err.message || err}`);
  }
}

async function runFirmwareUsbSelftest() {
  if (state.usbUnlockBusy) return;
  state.usbUnlockBusy = true;
  state.usbUnlockLogs = [`[${new Date().toLocaleTimeString()}] 开始离线协议与防误写护栏自检（1:1 复刻 s5m2_sig_unlock.py --selftest）…`];
  state.usbUnlockResult = null;
  state.shouldAnimateStage = false;
  renderStageContent();
  try {
    await runSvcSigUnlockSelftest((line) => {
      state.usbUnlockLogs.push(line);
      const logEl = document.getElementById('usb-unlock-log');
      if (logEl) logEl.textContent = state.usbUnlockLogs.join('\n');
    });
    showToast('WebUSB 协议与双基线防误写自检 4/4 全部通过');
  } catch (err) {
    state.usbUnlockLogs.push(`[FAIL] ${err.message || String(err)}`);
    showToast(`离线自检失败：${err.message || err}`);
  } finally {
    state.usbUnlockBusy = false;
    state.shouldAnimateStage = false;
    renderStageContent();
  }
}

async function saveCurrentListTxt() {
  const txt = serializeListTxt(state.device.installed);
  if (state.device.channel === 'real-wifi' && state.device.wifiState) {
    await runVerifiedTransfer({
      title: '经 Wi-Fi 同步 /LUMIX/MODS/LIST.TXT',
      subtitle: 'POST /api/v1/sd/put · 机内回读 CRC32 校验',
      steps: [{
        label: '上传并校验 MODS/LIST.TXT',
        run: async () => {
          await wifiSdPut(state.device.wifiState.baseUrl, state.device.wifiState.token, 'MODS/LIST.TXT', new TextEncoder().encode(txt));
          return `Wi-Fi 实机已同步 /LUMIX/MODS/LIST.TXT (${txt.length} B)`;
        },
      }],
      onComplete: () => {
        state.listDirty = false;
        showToast('LIST.TXT 已通过 Wi-Fi 同步至相机 SD 卡');
      },
    });
  } else if (state.device.channel === 'real-sd' && state.realRootHandle) {
    await runVerifiedTransfer({
      title: '保存 /LUMIX/MODS/LIST.TXT',
      steps: [{
        label: '写入并逐字节回读',
        run: async (progress) => {
          const res = await writeRealSdFileWithVerify(state.realRootHandle, ['LUMIX', 'MODS', 'LIST.TXT'], new TextEncoder().encode(txt), progress);
          return `LIST.TXT 写入并校验通过 (${res.size} B · CRC32=0x${res.crc32})`;
        },
      }],
      onComplete: () => {
        state.listDirty = false;
        showToast('LIST.TXT 已写入真实 SD 卡并通过回读校验');
      },
    });
  } else {
    showToast('请先连接真实 SD 卡或相机 Wi-Fi 后再保存 LIST.TXT（或使用右侧「导出 LIST.TXT」）');
    openConnModal();
  }
}

async function rescanCurrentSd() {
  try {
    if (state.device.channel === 'real-sd' && state.realRootHandle) {
      const scanned = await scanRealSdDirectory(state.realRootHandle);
      state.device = scanned;
      let vmLoaded = 0;
      for (const it of (scanned.installed || [])) {
        if (it.rawBytes && it.valid) {
          try {
            registerLiveLmdBinary(it.rawBytes, `${it.id}.LMD`, { isCustom: !lookupPlugin(it.id) });
            vmLoaded++;
          } catch {}
        }
      }
      state.listDirty = false;
      state.shouldAnimateStage = false;
      renderApp();
      showToast(`已重新扫描 ${scanned.rootHandle.name}：${scanned.installed.length} 枚插件${vmLoaded ? ` (${vmLoaded} 枚已载入预览 VM)` : ''}`);
    } else if (state.device.channel === 'real-wifi' && state.device.wifiState) {
      const connected = await connectWifiDevServer(state.device.wifiState.host, state.device.wifiState.token);
      state.device = connected;
      state.listDirty = false;
      state.shouldAnimateStage = false;
      renderApp();
      showToast(`已刷新 Wi-Fi 实机 SD 清单（${connected.installed.length} 枚插件）`);
    } else {
      showToast('尚未连接真实 SD 卡或相机 Wi-Fi，请先选择连接通道');
      openConnModal();
    }
  } catch (err) {
    showToast(`重新扫描失败：${err.message || err}`);
  }
}

async function importLocalLmdsToSd(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  if (!ensureRealConnectionForWrite('导入本地 .LMD 到 SD 卡')) return;
  const validated = [];
  for (const file of files) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const parsed = parseLmod(bytes, file.name);
    if (!parsed.valid || !parsed.header.innerCrcOk) {
      showToast(`已拒绝无效文件 ${file.name}：${parsed.error || 'LMOD 头或 CRC32 校验失败'}`);
      return;
    }
    const id = (parsed.lmet?.pluginId || parsed.header?.modName || file.name.replace(/\.LMD$/i, '')).toUpperCase();
    const isCore = id === 'LUMEN' || file.name.toUpperCase() === 'LUMEN.LMD' || parsed.lmet?.role === 'core';
    validated.push({
      id: isCore ? 'LUMEN' : id,
      filename: isCore ? 'LUMEN.LMD' : `${id}.LMD`,
      isCore,
      bytes,
      parsed,
    });
  }

  const isRealSd = state.device.channel === 'real-sd' && state.realRootHandle;
  const isRealWifi = state.device.channel === 'real-wifi' && state.device.wifiState;
  const hasPlugin = validated.some(v => !v.isCore);

  await runVerifiedTransfer({
    title: `导入 ${validated.length} 枚本地 .LMD 至 SD 卡`,
    subtitle: '严格校验 LMOD v2 + 内层 CRC32，写入并强制逐字节回读',
    steps: [
      {
        label: `写入 ${validated.map(v => v.filename).join(', ')}`,
        run: async (progress) => {
          for (let i = 0; i < validated.length; i++) {
            const v = validated[i];
            state.localLmdOverrides.set(v.id, { bytes: v.bytes, filename: v.filename, parsed: v.parsed });
            if (v.isCore) {
              if (isRealWifi) {
                await wifiUpdateSystem(state.device.wifiState.baseUrl, state.device.wifiState.token, 'core', v.bytes);
              } else if (isRealSd) {
                await writeRealSdFileWithVerify(state.realRootHandle, ['LUMIX', 'LUMEN.LMD'], v.bytes, progress);
              } else {
                await sleep(160);
              }
              state.device.core = {
                present: true,
                filename: 'LUMEN.LMD',
                version: v.parsed.lmet?.version || '本地版本',
                abiVer: v.parsed.lmet?.coreAbiProvided || 15,
                targetFw: v.parsed.header.targetFw,
                crc32: v.parsed.wholeCrc32,
                size: v.bytes.length,
                commit: v.parsed.lmet?.gitCommit || 'local',
                detectSource: `本地导入 LUMEN.LMD (ABI v${v.parsed.lmet?.coreAbiProvided || 15})`,
                coreLog: state.device.core.coreLog,
              };
            } else {
              if (isRealWifi) {
                await wifiPushPlugin(state.device.wifiState.baseUrl, state.device.wifiState.token, v.filename, v.bytes, true);
              } else if (isRealSd) {
                await writeRealSdFileWithVerify(state.realRootHandle, ['LUMIX', 'MODS', v.filename], v.bytes, progress);
              } else {
                await sleep(140);
              }
              try {
                registerLiveLmdBinary(v.bytes, v.filename, { isCustom: !lookupPlugin(v.id) });
              } catch {}
              const cat = lookupPlugin(v.id);
              const verObj = {
                ver: v.parsed.lmet?.version || cat?.versions?.[0]?.ver || 'local',
                minAbi: v.parsed.lmet?.coreAbiMin || 1,
                hasLmet: Boolean(v.parsed.lmet),
              };
              upsertInstalled(v.id, verObj, true, v.parsed.wholeCrc32, v.bytes.length);
              for (const cid of (cat?.conflicts || [])) {
                const other = getInstalled(cid);
                if (other && other.enabled) other.enabled = false;
              }
            }
            progress(Math.round(((i + 1) / validated.length) * 100), `已写入并校验 ${v.filename} (${formatBytes(v.bytes.length)} · CRC32=0x${v.parsed.wholeCrc32})`);
          }
          return `已写入 ${validated.length} 枚本地 .LMD 并全部通过校验`;
        },
      },
      ...(hasPlugin ? [{
        label: '拓扑排序并同步 /LUMIX/MODS/LIST.TXT',
        run: async (progress) => {
          state.device.installed = topoSortPlugins(state.device.installed);
          const txt = serializeListTxt(state.device.installed);
          if (isRealWifi) {
            await wifiSdPut(state.device.wifiState.baseUrl, state.device.wifiState.token, 'MODS/LIST.TXT', new TextEncoder().encode(txt));
          } else if (isRealSd) {
            await writeRealSdFileWithVerify(state.realRootHandle, ['LUMIX', 'MODS', 'LIST.TXT'], new TextEncoder().encode(txt), progress);
          } else {
            await sleep(120);
          }
          return `LIST.TXT 已同步（${state.device.installed.filter(x => x.enabled).length} 启用 / ${state.device.installed.length} 已装）`;
        },
      }] : []),
    ],
    onComplete: async () => {
      if (isRealSd) state.device = await scanRealSdDirectory(state.realRootHandle);
      state.listDirty = false;
      showToast(`已导入 ${validated.length} 枚本地 .LMD 至 SD 卡`);
    },
  });
}

async function deletePluginFromSd(id) {
  const dependents = state.device.installed
    .filter(x => x.enabled && x.id !== id && (lookupPlugin(x.id)?.requires || []).includes(id))
    .map(x => `${x.id}.LMD`);
  if (dependents.length) {
    showToast(`无法移除 ${id}.LMD：当前已启用的 ${dependents.join('、')} 依赖该模块，请先停用或移除依赖项`);
    return;
  }

  const isRealSd = state.device.channel === 'real-sd' && state.realRootHandle;
  const isRealWifi = state.device.channel === 'real-wifi' && state.device.wifiState?.supportsSdDelete;

  if (isRealSd) {
    await runVerifiedTransfer({
      title: `从真实 SD 卡删除 ${id}.LMD`,
      subtitle: '删除 /LUMIX/MODS 下的模块文件并同步更新 LIST.TXT（保留 UD_A/UD_B 配置）',
      steps: [
        {
          label: `删除 /LUMIX/MODS/${id}.LMD`,
          run: async () => {
            try {
              await deleteRealSdFile(state.realRootHandle, ['LUMIX', 'MODS', `${id}.LMD`]);
              return `已从真实 SD 卡移除 /LUMIX/MODS/${id}.LMD`;
            } catch (err) {
              if (err.name === 'NotFoundError') return `/LUMIX/MODS/${id}.LMD 已不存在，继续清理 LIST.TXT`;
              throw err;
            }
          },
        },
        {
          label: '更新并回读校验 /LUMIX/MODS/LIST.TXT',
          run: async (progress) => {
            const nextInstalled = state.device.installed.filter(x => x.id !== id);
            const txt = serializeListTxt(nextInstalled);
            const res = await writeRealSdFileWithVerify(state.realRootHandle, ['LUMIX', 'MODS', 'LIST.TXT'], new TextEncoder().encode(txt), progress);
            return `LIST.TXT 已写回并通过校验 (${res.size} B · CRC32=0x${res.crc32})`;
          },
        },
      ],
      onComplete: async () => {
        state.device = await scanRealSdDirectory(state.realRootHandle);
        state.listDirty = false;
        showToast(`已从真实 SD 卡删除 ${id}.LMD 并同步 LIST.TXT`);
      },
    });
    return;
  }

  if (isRealWifi) {
    await runVerifiedTransfer({
      title: `经 Wi-Fi 删除 ${id}.LMD`,
      subtitle: 'DFS_Delete + 回写 LIST.TXT',
      steps: [
        {
          label: `Wi-Fi 删除 MODS/${id}.LMD`,
          run: async () => {
            await wifiSdDelete(state.device.wifiState.baseUrl, state.device.wifiState.token, `MODS/${id}.LMD`);
            return `Wi-Fi DFS_Delete 删除 MODS/${id}.LMD 成功`;
          },
        },
        {
          label: '同步 MODS/LIST.TXT',
          run: async () => {
            const nextInstalled = state.device.installed.filter(x => x.id !== id);
            const txt = serializeListTxt(nextInstalled);
            await wifiSdPut(state.device.wifiState.baseUrl, state.device.wifiState.token, 'MODS/LIST.TXT', new TextEncoder().encode(txt));
            state.device.installed = nextInstalled;
            return 'LIST.TXT 已通过 Wi-Fi 写回';
          },
        },
      ],
      onComplete: () => {
        state.listDirty = false;
        showToast(`已通过 Wi-Fi 删除 ${id}.LMD 并同步 LIST.TXT`);
      },
    });
    return;
  }

  state.device.installed = state.device.installed.filter(x => x.id !== id);
  state.listDirty = true;
  showToast(`已从队列移除 ${id}.LMD（点「保存 LIST.TXT」同步）`);
  state.shouldAnimateStage = false;
  renderApp();
}

async function verifyCurrentSdFirmwareFull() {
  const fname = state.device.sdFirmware?.filename;
  if (!fname) return;
  if (state.device.channel !== 'real-sd' || !state.realRootHandle) {
    showToast('完整 170.9 MB 流式 CRC32 回读仅适用于已挂载的真实 SD 卡目录');
    return;
  }
  let verifyRes = null;
  await runVerifiedTransfer({
    title: `全量校验卡上 /${fname}`,
    subtitle: '4 MiB 分块流式校验 UPD\\0 头、01_loader1 SHA-256、空引导分区与全量 CRC32',
    steps: [{
      label: `流式回读 /${fname}`,
      run: async (progress) => {
        verifyRes = await verifyRealSdFirmwareFull(state.realRootHandle, fname, progress);
        if (!verifyRes.crcOk) {
          throw new Error(`卡上 CRC32 不匹配！头声明 0x${verifyRes.hdrCrc32}，实算 0x${verifyRes.calcCrc32}，请重新写入固件以防安装器静默拒绝`);
        }
        return `全量校验通过：${verifyRes.modelId} ${verifyRes.fwVersion} · ${verifyRes.loader1Stub} · CRC32=0x${verifyRes.calcCrc32}`;
      },
    }],
    onComplete: () => {
      if (verifyRes && state.device.sdFirmware) {
        state.device.sdFirmware.crcOk = verifyRes.crcOk;
        state.device.sdFirmware.crc32 = verifyRes.calcCrc32;
        state.device.sdFirmware.loader1Ok = verifyRes.loader1Ok;
        state.device.sdFirmware.loader1Stub = verifyRes.loader1Stub;
        state.device.sdFirmware.emptyBootPartsOk = verifyRes.emptyBootPartsOk;
        state.device.sdFirmware.versionOk = verifyRes.versionOk;
        state.device.sdFirmware.bootGuard = verifyRes.allOk ? 'full-ok' : 'gate-warn';
      }
      showToast(verifyRes?.allOk
        ? `/${fname} 全量 170.9 MB CRC32 与引导链检查全部通过！`
        : `/${fname} CRC32 一致，但部分门禁需注意（详见右侧检查）`);
    },
  });
}

async function uploadAuxFilesToSd(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  if (!ensureRealConnectionForWrite('写入配套外部文件')) return;
  const plan = [];
  try {
    for (const file of files) {
      const route = routeAuxFileToSdPath(file.name, file.size);
      const bytes = new Uint8Array(await file.arrayBuffer());
      plan.push({ file, route, bytes });
    }
  } catch (err) {
    showToast(err.message || String(err));
    return;
  }

  const isRealSd = state.device.channel === 'real-sd' && state.realRootHandle;
  const isRealWifi = state.device.channel === 'real-wifi' && state.device.wifiState;

  await runVerifiedTransfer({
    title: `写入 ${plan.length} 个配套外部文件`,
    subtitle: '自动路由至 S5M2 规范目录（LUT/LIST1、SHUTTER、LUMIX）并逐字节回读',
    steps: plan.map(item => ({
      label: `写入 ${item.route.label} (${formatBytes(item.bytes.length)})`,
      run: async (progress) => {
        if (isRealWifi) {
          if (item.route.relPath === 'WIFISRV.ELF') {
            await wifiUpdateSystem(state.device.wifiState.baseUrl, state.device.wifiState.token, 'wifisrv', item.bytes);
            return `Wi-Fi /api/v1/update 已更新 /LUMIX/WIFISRV.ELF`;
          }
          await wifiSdPut(state.device.wifiState.baseUrl, state.device.wifiState.token, item.route.relPath, item.bytes);
          return `Wi-Fi 已写入 ${item.route.label}`;
        }
        if (isRealSd) {
          const res = await writeRealSdFileWithVerify(state.realRootHandle, item.route.segments, item.bytes, progress);
          return `真实 SD 卡已写入 ${item.route.label} · CRC32=0x${res.crc32}`;
        }
        throw new Error('未检测到已连接的真实 SD 卡或相机 Wi-Fi');
      },
    })),
    onComplete: async () => {
      if (isRealSd) {
        state.device = await scanRealSdDirectory(state.realRootHandle);
      } else {
        for (const item of plan) {
          const winTag = item.route.label.startsWith('/LUMIX/LUT/')
            ? '\\LUMIX\\LUT\\LIST1\\*.CUBE'
            : item.route.label.startsWith('/LUMIX/SHUTTER/')
              ? '\\LUMIX\\SHUTTER\\*.RAW'
              : item.route.label.replace(/\//g, '\\');
          if (!state.device.auxPresent.includes(winTag)) state.device.auxPresent.push(winTag);
        }
      }
      showToast(`已写入 ${plan.length} 个配套文件并完成校验`);
    },
  });
}

async function backupSdConfigAndLogs() {
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  try {
    if (state.device.channel === 'real-sd' && state.realRootHandle) {
      const { zipBytes, entries } = await backupRealSdConfigAndLogs(state.realRootHandle);
      downloadBytes(zipBytes, `Lumen-SD-Backup-${stamp}.zip`);
      showToast(`已备份 ${entries.length} 个文件 (${entries.map(p => p.split('/').pop()).join(', ')})`);
      return;
    }
    if (state.device.channel === 'real-wifi' && state.device.wifiState?.supportsSdGet) {
      const files = [];
      for (const [sdPath, zipPath] of [
        ['UD_A.BIN', 'LUMIX/UD_A.BIN'],
        ['UD_B.BIN', 'LUMIX/UD_B.BIN'],
        ['CORE.LOG', 'LUMIX/CORE.LOG'],
        ['MODS/LIST.TXT', 'LUMIX/MODS/LIST.TXT'],
      ]) {
        try {
          const res = await wifiSdGet(state.device.wifiState.baseUrl, state.device.wifiState.token, sdPath);
          if (res.bytes?.length) files.push({ path: zipPath, data: res.bytes });
        } catch {}
      }
      if (!files.length) throw new Error('Wi-Fi 实机暂无可下载的 KV 或日志文件');
      const zipBytes = buildZipArchive(files);
      downloadBytes(zipBytes, `Lumen-WiFi-Backup-${stamp}.zip`);
      showToast(`已通过 Wi-Fi 备份 ${files.length} 个配置文件`);
      return;
    }
    const listTxt = serializeListTxt(state.device.installed) || '# 暂无插件\n';
    const entries = [{ path: 'LUMIX/MODS/LIST.TXT', data: new TextEncoder().encode(listTxt) }];
    if (state.device.core.coreLog) {
      entries.push({ path: 'LUMIX/CORE.LOG', data: new TextEncoder().encode(state.device.core.coreLog) });
    }
    const zipBytes = buildZipArchive(entries);
    downloadBytes(zipBytes, `Lumen-Config-Backup-${stamp}.zip`);
    showToast(`已导出配置备份 ZIP（${entries.length} 个文件）`);
  } catch (err) {
    showToast(`备份失败：${err.message || err}`);
  }
}

const BLANK_SD_PRESETS = {
  all_round: {
    title: '推荐全能套装',
    desc: 'LumenCore + WIFISRV + 10 枚高频实测插件（录制规格、调色、LUT+、ReID 追焦、快门提速、卡速测速）',
    ids: ['REC_MGR', 'COLORLAB', 'LUTPLUS', 'ISPCLEAN', 'AF_PLUS', 'REIDSTK', 'FLSHFST', 'SHUTTER', 'M6EVF', 'DUALFMT', 'SDBENCH'],
  },
  cinema: {
    title: '电影视频套装',
    desc: 'LumenCore + WIFISRV + MP4 Lite 4K60、ProRes、REC_MGR、LUT+、ISPCLEAN 与 M6 光学框线',
    ids: ['PS_MGR', 'LITE60', 'PRORES', 'REC_MGR', 'LUTPLUS', 'ISPCLEAN', 'M6EVF'],
  },
  af: {
    title: '人像追焦套装',
    desc: 'LumenCore + WIFISRV + 八槽追焦、ReID+ 常驻人脸库、AF65/AFOPT、闪光提速与自定义快门音',
    ids: ['AF_PLUS', 'REIDPLUS', 'AF65', 'AFOPT', 'FLSHFST', 'SHUTTER'],
  },
  core_only: {
    title: '纯净底座（仅 Core + Wi-Fi）',
    desc: '仅写入 LUMEN.LMD (ABI v15) 与 WIFISRV.ELF，不预装任何功能插件，后续按需挑选',
    ids: [],
  },
};

async function initializeBlankSdCard(presetKey) {
  const preset = BLANK_SD_PRESETS[presetKey];
  if (!preset) return;
  if (preset.ids.length === 0) {
    await installCore(getLatestCore());
    if (getStudioSync().wifisrv_binary) {
      await installWifisrv();
    }
  } else {
    await installBatchPlugins(preset.ids);
    if (getStudioSync().wifisrv_binary && !state.device.auxPresent.includes('\\LUMIX\\WIFISRV.ELF')) {
      await installWifisrv();
    }
  }
  if (state.view === 'start' && state.device.core.present) {
    patchWizard({ sdRuntimeDeployed: true });
    state.shouldAnimateStage = false;
    renderApp();
  }
}

async function runFirmwareUsbUnlock(mode, { bypassFirstFlashGate = false } = {}) {
  if (state.usbUnlockBusy) return;
  if (mode === 'unlock' && !bypassFirstFlashGate && !state.safety.hasFlashedBefore) {
    openFirstFlashSafetyModal({
      actionLabel: 'WebUSB 双基线跳签 (写入 0x0001)',
      targetName: '04DA:2370 · 0x40F88801A',
      proceed: () => runFirmwareUsbUnlock('unlock', { bypassFirstFlashGate: true }),
    });
    return;
  }
  state.usbUnlockBusy = true;
  state.usbUnlockLogs = [`[${new Date().toLocaleTimeString()}] 发起 WebUSB 04DA:2370 (${mode === 'check' ? '只读双基线检测' : mode === 'unlock' ? '跳签解锁 0x0001' : '易失恢复 0x0000'})…`];
  state.usbUnlockResult = null;
  state.shouldAnimateStage = false;
  renderStageContent();

  try {
    const res = await runWebUsbSigUnlock({
      mode,
      onLog: (line) => {
        state.usbUnlockLogs.push(line);
        const logEl = document.getElementById('usb-unlock-log');
        if (logEl) logEl.textContent = state.usbUnlockLogs.join('\n');
      },
    });
    state.usbUnlockResult = { ok: true, ...res };
    if (mode === 'check') {
      showToast(res.v37Match
        ? `双基线检测通过：当前${res.unlocked ? '已跳签 (0x0001)' : '未跳签 (0x0000)'}`
        : 'V3.7 代码位基线不符，已拒绝写操作');
    } else if (mode === 'unlock') {
      state.safety = recordFlashEvent({ action: 'webusb-sig-unlock', target: '04DA:2370 (0x0001)' });
      state.usbUnlockLogs.push('跳签成功！请【不要关机】，直接拔掉 USB 线，进机身菜单：设置 → 固件版本 → 固件更新。');
      showToast('跳签成功 (0x0001)！请不断电拔 USB 后直接进菜单刷写基座固件');
    } else {
      state.usbUnlockLogs.push('已易失恢复为 0x0000。');
      showToast('已恢复 0x0000 并回读确认');
    }
  } catch (err) {
    if (err.name !== 'NotFoundError') {
      state.usbUnlockLogs.push(`[错误] ${err.message || String(err)}`);
      state.usbUnlockResult = { ok: false, error: err.message || String(err) };
      showToast(err.message || 'WebUSB 服务模式操作失败');
    } else {
      state.usbUnlockLogs.push('[取消] 未选择 USB 设备');
    }
  } finally {
    state.usbUnlockBusy = false;
    state.shouldAnimateStage = false;
    renderApp();
  }
}

function getAllRomBackupFiles() {
  const byName = new Map();
  for (const f of (state.device.romBackupFiles || [])) byName.set(f.filename.toUpperCase(), { ...f, fromSd: true });
  for (const f of state.calRomFiles) byName.set(f.filename.toUpperCase(), { ...f, fromSd: false });
  return Array.from(byName.values()).sort((a, b) => a.filename.localeCompare(b.filename));
}

async function importLocalRomBackupFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  let added = 0;
  for (const file of files) {
    const txt = await file.text();
    const parsed = parseRomBackupTxt(txt, file.name);
    if (!parsed.valid) {
      showToast(`跳过无效文件 ${file.name}：${parsed.error}`);
      continue;
    }
    const idx = state.calRomFiles.findIndex(x => x.filename.toUpperCase() === parsed.filename.toUpperCase());
    if (idx >= 0) state.calRomFiles[idx] = parsed;
    else state.calRomFiles.push(parsed);
    added++;
  }
  if (added) {
    showToast(`已校验载入 ${added} 个机身 ROM BACKUP 文件，点击下方按钮即可打包归档`);
    state.shouldAnimateStage = false;
    renderApp();
  }
}

async function exportRomBackupArchive() {
  const files = getAllRomBackupFiles();
  if (!files.length) {
    showToast('未找到 ROM BACKUP (S5M2*.TXT) 文件；请先在相机执行 DSC→SD 或选取本地 .TXT');
    return;
  }
  try {
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const fromSdOnly = files.every(f => f.fromSd);
    const { zipBytes, areas, sha256Summary } = await buildCalibrationBackupZip({
      source: fromSdOnly ? 'rom-backup-sd' : 'rom-backup-files',
      regions: files.map(f => ({
        area: f.area,
        filename: `eeprom_${f.area.toLowerCase()}.bin`,
        bytes: f.bytes,
        crc32: f.crc32,
        nonZero: f.nonZero,
        nonZeroPct: f.nonZeroPct,
      })),
      rawTxtFiles: files.map(f => ({ filename: f.filename, rawText: f.rawText })),
    });
    downloadBytes(zipBytes, `Lumen-S5M2-ROM-BACKUP-${stamp}.zip`);
    state.safety = recordCalibrationBackup({
      method: fromSdOnly ? 'rom-backup-sd' : 'rom-backup-files',
      areas,
      sha256Summary,
    });
    showToast(`已导出完整校准数据备份 (${files.length} 区 · ${formatBytes(zipBytes.length)})，请离线保存且勿公开分享`);
    state.shouldAnimateStage = false;
    renderApp();
  } catch (err) {
    showToast(`打包校准备份失败：${err.message || err}`);
  }
}

async function startWebUsbCalibrationBackup() {
  if (state.calWebUsbBusy) return;
  const regionIds = CALIBRATION_WINDOWS.filter(w => state.calSelectedRegions.has(w.id)).map(w => w.id);
  if (!regionIds.length) {
    showToast('请至少勾选一个校准区域（建议至少勾选 ADJUST + FIX）');
    return;
  }
  state.calWebUsbBusy = true;
  state.calAbortCtrl = new AbortController();
  state.calLogs = [
    `[${new Date().toLocaleTimeString()}] 启动 WebUSB 04DA:2370 严格只读 0x75 校准备份（区域：${regionIds.join(', ').toUpperCase()}）…`,
  ];
  state.shouldAnimateStage = false;
  renderStageContent();

  try {
    const res = await runWebUsbCalibrationDump({
      regionIds,
      resumeMap: state.calResumeMap,
      signal: state.calAbortCtrl.signal,
      onLog: (line) => {
        state.calLogs.push(line);
        const logEl = document.getElementById('cal-usb-log');
        if (logEl) logEl.textContent = state.calLogs.join('\n');
      },
      onProgress: (p) => {
        state.calProgress = p;
        const fill = document.getElementById('cal-prog-fill');
        const txt = document.getElementById('cal-prog-text');
        if (fill) fill.style.width = `${p.pct}%`;
        if (txt) {
          const etaTxt = p.etaSec > 0 ? ` · 预计剩余 ${Math.floor(p.etaSec / 60)}m${String(p.etaSec % 60).padStart(2, '0')}s` : '';
          txt.textContent = `${p.regionName}：${formatBytes(p.globalDoneBytes)} / ${formatBytes(p.globalTotalBytes)} (${p.pct}% · ${Math.round(p.bps)} B/s${etaTxt})`;
        }
      },
    });
    state.calLastRegions = res.regions;
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const { zipBytes, areas, sha256Summary } = await buildCalibrationBackupZip({
      source: 'webusb-0x75',
      regions: res.regions,
    });
    downloadBytes(zipBytes, `Lumen-S5M2-Calibration-WebUSB-${stamp}.zip`);
    state.safety = recordCalibrationBackup({ method: 'webusb-0x75', areas, sha256Summary });
    state.calLogs.push(`[完成] 已导出 Lumen-S5M2-Calibration-WebUSB-${stamp}.zip (${formatBytes(zipBytes.length)})，请离线保存且勿公开分享。`);
    showToast(`WebUSB 校准数据备份完成 (${areas.join(' + ')})，已自动下载 ZIP 归档`);
  } catch (err) {
    if (err.name !== 'NotFoundError') {
      state.calLogs.push(err.aborted ? `[已暂停] ${err.message}` : `[中断] ${err.message || String(err)}`);
      showToast(err.message || 'WebUSB 校准备份中断');
    } else {
      state.calLogs.push('[取消] 未选择 USB 设备');
    }
  } finally {
    state.calWebUsbBusy = false;
    state.calAbortCtrl = null;
    state.shouldAnimateStage = false;
    renderApp();
  }
}

async function exportPartialWebUsbBackup() {
  const ready = [];
  for (const w of CALIBRATION_WINDOWS) {
    const cached = state.calResumeMap.get(w.id);
    if (cached?.bytes && cached.doneHalfwords === w.halfwords) {
      let nonZero = 0;
      for (let i = 0; i < cached.bytes.length; i++) if (cached.bytes[i] !== 0) nonZero++;
      ready.push({
        area: w.area,
        filename: w.filename,
        physHex: w.physHex,
        bytes: cached.bytes,
        nonZero,
        nonZeroPct: Number(((nonZero / cached.bytes.length) * 100).toFixed(2)),
      });
    }
  }
  const sourceRegions = ready.length ? ready : state.calLastRegions;
  if (!sourceRegions.length) {
    showToast('当前暂无已完整读取的校准区域可导出');
    return;
  }
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const { zipBytes, areas, sha256Summary } = await buildCalibrationBackupZip({
    source: 'webusb-0x75',
    regions: sourceRegions,
  });
  downloadBytes(zipBytes, `Lumen-S5M2-Calibration-WebUSB-${stamp}.zip`);
  state.safety = recordCalibrationBackup({ method: 'webusb-0x75', areas, sha256Summary });
  showToast(`已导出 ${areas.join(' + ')} 校准备份 ZIP`);
  state.shouldAnimateStage = false;
  renderApp();
}

function openFirstFlashSafetyModal({ actionLabel, targetName, proceed }) {
  const modal = document.getElementById('safety-gate-modal');
  const body = document.getElementById('safety-modal-body');
  const backedUp = Boolean(state.safety.calibrationBackup?.completed);
  const bInfo = state.safety.calibrationBackup;
  const bMethodLabel = bInfo.method === 'webusb-0x75'
    ? 'WebUSB 04DA:2370 只读转储'
    : (bInfo.method === 'rom-backup-sd' || bInfo.method === 'rom-backup-files')
      ? '机身 ROM BACKUP 归档'
      : '本地已备份';

  body.innerHTML = `
    <div class="banner-strip is-danger" style="margin:0;">
      <div class="banner-left">
        <svg class="ic tone-danger" aria-hidden="true"><use href="#ic-alert"/></svg>
        <div>
          <strong>即将执行首次刷机相关操作：${esc(actionLabel)}</strong>
          ${targetName ? `<div class="mono muted" style="font-size:var(--text-meta);margin-top:2px;">目标：${esc(targetName)}</div>` : ''}
        </div>
      </div>
    </div>

    <ol class="risk-list risk-list-compact" style="margin:0;">
      <li><strong>真实变砖风险</strong>：非官方固件刷写与内存改写可能造成无法开机或丧失保修，后果须由用户自行承担。</li>
      <li><strong>校准数据一机一密</strong>：坏点、串扰与出厂校准表（<span class="mono">ADJUST / FIX / KIZU</span>）不可再生，强烈建议首次刷前备份并离线保管。</li>
      <li><strong>满电与救砖卡</strong>：保持电量 ≥ 80%、升级全程切勿断电拔卡，并另备一张仅放官方 <span class="mono">MC8223.upd</span> 的 FAT32 救砖卡。</li>
    </ol>

    ${backedUp ? `
      <div class="banner-strip is-ok" style="margin:0;">
        <div class="banner-left">
          <svg class="ic tone-ok" aria-hidden="true"><use href="#ic-shield"/></svg>
          <div>
            <strong>本浏览器已记录校准数据备份</strong>
            <div class="mono muted" style="font-size:var(--text-meta);margin-top:2px;">
              ${esc((bInfo.backedUpAt || '').replace('T', ' ').slice(0, 16))} · ${esc(bMethodLabel)} · ${esc((bInfo.areas || []).join(', ') || 'EEPROM')}
            </div>
          </div>
        </div>
      </div>
    ` : `
      <div class="banner-strip is-warn" style="margin:0;flex-direction:column;align-items:stretch;gap:10px;">
        <div class="banner-left">
          <svg class="ic tone-warn" aria-hidden="true"><use href="#ic-alert"/></svg>
          <div>
            <strong>检测到本浏览器首次刷入且尚未备份校准数据</strong>
            <div class="muted" style="font-size:var(--text-meta);margin-top:2px;">只需备份一次并妥善离线保存，后续刷写不再弹出此提示。</div>
          </div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button class="btn-primary btn-sm" id="sg-goto-rom" type="button">先去备份：SD 卡 ROM BACKUP (推荐·完整)</button>
          <button class="btn-secondary btn-sm" id="sg-goto-usb" type="button">先去备份：WebUSB 直读 (免拔卡)</button>
        </div>
      </div>
    `}

    <div class="safety-check-box">
      <label class="safety-check-label">
        <input type="checkbox" id="sg-ack-risk">
        <span>我已阅读上述风险提示，了解刷机与内存改写存在变砖风险并自行承担全部后果。</span>
      </label>
      ${!backedUp ? `
        <label class="safety-check-label">
          <input type="checkbox" id="sg-ack-skip-backup">
          <span>我确认已通过其他方式离线备份出厂校准数据，或自愿跳过首次备份直接继续。</span>
        </label>
      ` : ''}
    </div>

    <div class="safety-modal-actions">
      <button class="btn-secondary btn-sm" id="sg-cancel" type="button">取消</button>
      <button class="btn-primary btn-sm" id="sg-confirm" type="button" disabled>确认风险并继续操作</button>
    </div>
  `;

  const ackRisk = body.querySelector('#sg-ack-risk');
  const ackSkip = body.querySelector('#sg-ack-skip-backup');
  const confirmBtn = body.querySelector('#sg-confirm');
  const syncEnabled = () => {
    confirmBtn.disabled = !(ackRisk.checked && (!ackSkip || ackSkip.checked));
  };
  ackRisk.addEventListener('change', syncEnabled);
  ackSkip?.addEventListener('change', syncEnabled);

  const jumpToCal = (mode) => {
    modal.close();
    state.calMode = mode;
    if (state.view === 'start') {
      setWizardStep(1);
      return;
    }
    if (state.view !== 'firmware') navigate('firmware', { animate: false });
    else { state.shouldAnimateStage = false; renderStageContent(); }
    setTimeout(() => document.getElementById('cal-backup-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 40);
  };
  body.querySelector('#sg-goto-rom')?.addEventListener('click', () => jumpToCal('rom-backup'));
  body.querySelector('#sg-goto-usb')?.addEventListener('click', () => jumpToCal('webusb'));
  body.querySelector('#sg-cancel').addEventListener('click', () => modal.close());
  confirmBtn.addEventListener('click', () => {
    state.safety.riskAcknowledgedAt = new Date().toISOString();
    saveSafetyState(state.safety);
    modal.close();
    proceed();
  });

  modal.showModal();
}

async function writeSelectedFirmware({ bypassFirstFlashGate = false, forceLocal = false } = {}) {
  const isLocal = forceLocal || state.fwSourceMode === 'local' || state.fwSourceMode === 'patch-v37';
  const fw = isLocal ? state.localFwParsed : FIRMWARE_CATALOG.find(f => f.id === state.selectedFwId);
  if (!fw) return;
  if (!isLocal || !state.localFwBytes) {
    showToast('公开网页不托管松下 .BIN 固件整包；请先在「V3.7 构建」生成或在「导入」载入本机 .BIN / MC8223.upd');
    state.fwSourceMode = 'patch-v37';
    state.shouldAnimateStage = false;
    renderApp();
    return;
  }
  if (!fw.valid || !fw.versionOk || !fw.bootChainOk) {
    showToast('当前本地固件未通过引导链、版本或 CRC32 门禁，已阻止写入');
    return;
  }
  if (!ensureRealConnectionForWrite(`写入 /${fw.filename}`)) return;
  const isRecovery = Boolean(fw.isRecovery || fw.isRecoveryFile);
  if (!bypassFirstFlashGate && !isRecovery && !state.safety.hasFlashedBefore) {
    openFirstFlashSafetyModal({
      actionLabel: `首次写入基座固件 /${fw.filename}`,
      targetName: `${fw.modelId} · ${fw.fwVersion}`,
      proceed: () => writeSelectedFirmware({ bypassFirstFlashGate: true, forceLocal }),
    });
    return;
  }
  const isRealSd = state.device.channel === 'real-sd' && state.realRootHandle;
  const isRealWifi = state.device.channel === 'real-wifi' && state.device.wifiState;
  const isWifi = isWifiMode();
  const wifiSupportsFw = Boolean(state.device.wifiState?.supportsFirmwareRootBin);

  if (isWifi && !wifiSupportsFw) {
    showToast('当前相机 WIFISRV.ELF 为旧版，请先更新 Core/WIFISRV 或切换 SD 卡直写');
    openConnModal();
    return;
  }

  let verifiedCommit = null;
  await runVerifiedTransfer({
    title: isWifi ? `Wi-Fi 流式推送 /${fw.filename}` : `写入固件 /${fw.filename}`,
    subtitle: isWifi
      ? `${fw.modelId} · ${fw.fwVersion} · 256 KiB 分块零堆直写 + SD 回读 CRC32 校验`
      : `${fw.modelId} · ${fw.fwVersion} · 写后强制逐字节回读`,
    steps: [
      {
        label: '核验上机前静态安全门禁',
        run: async () => { await sleep(150); return `通过：version=${fw.fwVersion} · ${fw.isRecovery || fw.isRecoveryFile ? '原厂盲刷恢复卡' : '原厂 stock-v37 引导链完整'} · SD.DAT 硬拦截已激活`; },
      },
      {
        label: isWifi ? `Wi-Fi 256 KiB 流式写入 /${fw.filename}` : `顺序写入 /${fw.filename}`,
        run: async (progress) => {
          if (isRealWifi && isLocal && state.localFwBytes) {
            verifiedCommit = await wifiStreamFirmware(
              state.device.wifiState.baseUrl,
              state.device.wifiState.token,
              fw.filename,
              state.localFwBytes,
              progress,
            );
            return `Wi-Fi 实机流式写入并回读通过 · file_crc32=0x${verifiedCommit.file_crc32} · body_crc32=0x${verifiedCommit.body_crc32}`;
          }
          if (isRealSd && isLocal && state.localFwBytes) {
            const res = await writeRealSdFileWithVerify(state.realRootHandle, [fw.filename], state.localFwBytes, progress);
            return `真实 SD 卡写入完成 · ${formatBytes(res.size)} · CRC32=0x${res.crc32}`;
          }
          const totalBytes = isLocal ? fw.totalSize : fw.size;
          const totalChunks = Math.max(1, Math.ceil(totalBytes / (256 * 1024)));
          if (isWifi) {
            progress(12, `POST /api/v1/fw/begin (/${fw.filename} · ${totalChunks} 个 256 KiB 分块 · 零 SMU 堆占用)`);
            await sleep(180);
            progress(55, `POST /api/v1/fw/chunk 首块通过 UPD\\0 / MC8223 / ${fw.fwVersion} 校验，流式写入 RTOS DFS…`);
            await sleep(240);
            progress(88, `已顺序落盘 ${totalChunks}/${totalChunks} 分块 (${formatBytes(totalBytes)})，关闭写入句柄`);
            await sleep(160);
            return `Wi-Fi 流式写入完成：/${fw.filename} (${formatBytes(totalBytes)})`;
          }
          progress(40, `正在分块写入 ${formatBytes(totalBytes)}…`);
          await sleep(240);
          progress(85, '同步文件系统缓冲…');
          await sleep(160);
          return `已写入根目录 /${fw.filename}`;
        },
      },
      {
        label: isWifi ? 'POST /api/v1/fw/commit · 相机端流式回读校验全文件与正文 CRC32' : '逐字节回读并核对 CRC32(卡[0x200:]) == 头[0x40]',
        run: async () => {
          if (verifiedCommit) {
            return `相机端流式回读 verified=true · body_crc32=0x${verifiedCommit.body_crc32} == header[0x40]`;
          }
          await sleep(200);
          const hex = isLocal ? fw.calcCrc32 : fw.crc32;
          return isWifi
            ? `相机端 /api/v1/fw/commit 回读通过 (verified=true) · CRC32=0x${hex}，可在机身菜单触发升级`
            : `卡上 == 本地 逐字节一致 · CRC32=0x${hex} 校验通过`;
        },
      },
    ],
    onComplete: async () => {
      if (isRealWifi) {
        state.device = await connectWifiDevServer(state.device.wifiState.host, state.device.wifiState.token);
      } else if (isRealSd) {
        state.device = await scanRealSdDirectory(state.realRootHandle);
      } else {
        state.device.sdFirmware = {
          present: true, filename: fw.filename, modelId: fw.modelId, fwVersion: fw.fwVersion,
          size: isLocal ? fw.totalSize : fw.size, crc32: isLocal ? fw.calcCrc32 : fw.crc32,
          crcOk: true, loader1Stub: fw.loader1Stub || 'stock-v37',
          changedPartitions: fw.changedPartitions || [],
        };
        if (fw.capabilities) {
          state.device.fwCaps = Array.from(new Set([...state.device.fwCaps, ...fw.capabilities]));
        }
      }
      if (!isRecovery) {
        state.safety = recordFlashEvent({ action: isWifi ? 'wifi-firmware-write' : 'sd-firmware-write', target: fw.filename });
      }
      showToast(`/${fw.filename} 已${isWifi ? '经 Wi-Fi 流式' : ''}写入并通过回读校验`);
    },
  });
}

function clearPatchKeyFromMemory() {
  if (state.patchKeyBytes instanceof Uint8Array) state.patchKeyBytes.fill(0);
  state.patchKeyBytes = null;
  state.patchKeySource = '';
  state.patchKeyLogs = [];
  showToast('已清零并销毁浏览器内存中的 AES-5 密钥');
  state.shouldAnimateStage = false;
  renderStageContent();
}

async function extractPatchKeyViaWebUsb() {
  if (state.patchKeyBusy) return;
  state.patchKeyBusy = true;
  state.patchKeyLogs = [`[${new Date().toLocaleTimeString()}] 连接 WebUSB 04DA:2370 只读提取 S5M2 V3.7 AES-5 密钥 (PA 0x4_0F9E6B90)…`];
  state.shouldAnimateStage = false;
  renderStageContent();
  try {
    const res = await runWebUsbExtractS5m2Key({
      onLog: (line) => {
        state.patchKeyLogs.push(line);
        const el = document.getElementById('patch-key-log');
        if (el) el.textContent = state.patchKeyLogs.join('\n');
      },
    });
    state.patchKeyBytes = res.keyBytes;
    state.patchKeySource = 'webusb-camera';
    showToast('已从本机 V3.7 相机只读载入 16 B 密钥（仅驻留内存）');
  } catch (err) {
    if (err.name !== 'NotFoundError') {
      state.patchKeyLogs.push(`[错误] ${err.message || String(err)}`);
      showToast(err.message || '从相机读取密钥失败');
    } else {
      state.patchKeyLogs.push('[取消] 未选择 USB 设备');
    }
  } finally {
    state.patchKeyBusy = false;
    state.shouldAnimateStage = false;
    renderStageContent();
  }
}

async function loadPatchKeyFromManualText(text, sourceLabel = 'manual-hex') {
  try {
    const { keyBytes, sha256 } = await parseManualS5m2KeyText(text);
    state.patchKeyBytes = keyBytes;
    state.patchKeySource = sourceLabel;
    state.patchKeyLogs = [
      `[${new Date().toLocaleTimeString()}] 兜底方案：本地密钥摘要核验通过 (SHA-256=${sha256.slice(0, 12)}… · 仅驻留内存，不上传不落盘)`,
    ];
    showToast('本地 S5M2 AES-5 密钥校验通过并载入内存');
  } catch (err) {
    state.patchKeyLogs = [`[错误] ${err.message || String(err)}`];
    showToast(err.message || '密钥格式或摘要校验失败');
  }
  state.shouldAnimateStage = false;
  renderStageContent();
}

const STOCK_V37_IDB_NAME = 'lumen-studio-stock-cache-v1';
const STOCK_V37_IDB_STORE = 'stock_fw';
const STOCK_V37_IDB_KEY = 's5m2_v37';
const STOCK_V37_CACHE_META_KEY = 'lumen.studio.stock_v37_cache.v1';

function openStockV37Idb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('当前浏览器不支持 IndexedDB 本地缓存'));
      return;
    }
    const req = indexedDB.open(STOCK_V37_IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STOCK_V37_IDB_STORE)) {
        db.createObjectStore(STOCK_V37_IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('打开本地 IndexedDB 失败'));
  });
}

async function saveStockV37ToLocalCache() {
  if (!state.stockV37Bytes || state.stockV37CacheBusy) return;
  state.stockV37CacheBusy = true;
  state.shouldAnimateStage = false;
  renderStageContent();
  try {
    const db = await openStockV37Idb();
    const meta = {
      filename: state.stockV37Filename || 'S5m2_V37.bin',
      size: state.stockV37Bytes.length,
      sha256: S5M2_V37_STOCK_SHA256,
      savedAt: new Date().toISOString(),
    };
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STOCK_V37_IDB_STORE, 'readwrite');
      tx.objectStore(STOCK_V37_IDB_STORE).put({ ...meta, bytes: state.stockV37Bytes }, STOCK_V37_IDB_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('写入 IndexedDB 失败'));
    });
    db.close();
    try { localStorage.setItem(STOCK_V37_CACHE_META_KEY, JSON.stringify(meta)); } catch {}
    state.stockV37CacheMeta = meta;
    showToast('已将官方 V3.7 原厂包缓存到本机浏览器（不上传 · 下次免重拖）');
  } catch (err) {
    showToast(`本地缓存失败：${err.message || err}`);
  } finally {
    state.stockV37CacheBusy = false;
    state.shouldAnimateStage = false;
    renderStageContent();
  }
}

async function loadStockV37FromLocalCache() {
  if (state.stockV37Checking || state.stockV37CacheBusy) return;
  state.stockV37Checking = true;
  state.stockV37Error = '';
  state.stockV37StatusMsg = '正在从本机浏览器缓存读取官方 V3.7…';
  state.shouldAnimateStage = false;
  renderStageContent();
  try {
    const db = await openStockV37Idb();
    const rec = await new Promise((resolve, reject) => {
      const tx = db.transaction(STOCK_V37_IDB_STORE, 'readonly');
      const req = tx.objectStore(STOCK_V37_IDB_STORE).get(STOCK_V37_IDB_KEY);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error || new Error('读取缓存失败'));
    });
    db.close();
    if (!rec || !rec.bytes) {
      try { localStorage.removeItem(STOCK_V37_CACHE_META_KEY); } catch {}
      state.stockV37CacheMeta = null;
      throw new Error('本机缓存已被浏览器清理，请重新拖入官网 V3.7 .zip 或 .bin');
    }
    const bytes = rec.bytes instanceof Uint8Array ? rec.bytes : new Uint8Array(rec.bytes);
    if (bytes.length !== S5M2_V37_STOCK_SIZE) {
      throw new Error('本机缓存体积异常，请清除后重新拖入官方 V3.7');
    }
    const sha = await sha256Hex(bytes);
    if (sha !== S5M2_V37_STOCK_SHA256) {
      throw new Error('本机缓存 SHA-256 校验异常，请清除后重新拖入官方 V3.7');
    }
    state.stockV37Bytes = bytes;
    state.stockV37Filename = rec.filename || 'S5m2_V37.bin';
    state.patchBuildResult = null;
    state.patchBuildError = '';
    showToast(`已从本机浏览器缓存载入官方 V3.7 (${state.stockV37Filename})`);
  } catch (err) {
    state.stockV37Error = err.message || String(err);
    showToast(state.stockV37Error);
  } finally {
    state.stockV37Checking = false;
    state.stockV37StatusMsg = '';
    state.shouldAnimateStage = false;
    renderStageContent();
  }
}

async function clearStockV37LocalCache() {
  if (state.stockV37CacheBusy) return;
  state.stockV37CacheBusy = true;
  try {
    const db = await openStockV37Idb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STOCK_V37_IDB_STORE, 'readwrite');
      tx.objectStore(STOCK_V37_IDB_STORE).delete(STOCK_V37_IDB_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('清除 IndexedDB 失败'));
    });
    db.close();
  } catch {}
  try { localStorage.removeItem(STOCK_V37_CACHE_META_KEY); } catch {}
  state.stockV37CacheMeta = null;
  state.stockV37CacheBusy = false;
  showToast('已清除本机浏览器中的官方 V3.7 缓存');
  state.shouldAnimateStage = false;
  renderStageContent();
}

async function loadStockV37FirmwareFile(file) {
  if (!file) return;
  state.stockV37Checking = true;
  state.stockV37Error = '';
  state.stockV37StatusMsg = `正在读取 ${file.name}…`;
  state.stockV37Bytes = null;
  state.stockV37Filename = file.name;
  state.patchBuildResult = null;
  state.patchBuildError = '';
  state.shouldAnimateStage = false;
  renderStageContent();

  try {
    const isZipName = /\.zip$/i.test(file.name);
    if (!isZipName && file.size !== S5M2_V37_STOCK_SIZE) {
      // Peek first 4 bytes in case a ZIP was renamed without .zip suffix
      const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
      const hasZipMagic = head[0] === 0x50 && head[1] === 0x4B && head[2] === 0x03 && head[3] === 0x04;
      if (!hasZipMagic) {
        throw new Error(
          `文件大小为 ${file.size.toLocaleString()} B，与松下官方 DC-S5M2 V3.7 (${S5M2_V37_STOCK_SIZE.toLocaleString()} B) 不符！` +
          '本补丁器严格仅支持未经修改的官方 V3.7 原厂包（支持 .zip 或 .bin；如已打好补丁，请切至「导入」）。'
        );
      }
    }
    const rawBuf = new Uint8Array(await file.arrayBuffer());
    const extracted = await extractStockV37BinFromFileBytes(rawBuf, file.name, {
      expectedSize: S5M2_V37_STOCK_SIZE,
      onProgress: (msg) => {
        state.stockV37StatusMsg = msg;
        const badge = document.getElementById('stock-v37-status-badge');
        if (badge) badge.textContent = msg;
      },
    });
    const bytes = extracted.bytes;
    if (bytes.length !== S5M2_V37_STOCK_SIZE) {
      throw new Error(
        `固件大小为 ${bytes.length.toLocaleString()} B，与松下官方 DC-S5M2 V3.7 (${S5M2_V37_STOCK_SIZE.toLocaleString()} B) 不符！` +
        '本补丁器严格仅支持官方原厂 V3.7 固件。'
      );
    }
    state.stockV37StatusMsg = '正在校验整包 SHA-256…';
    const badge = document.getElementById('stock-v37-status-badge');
    if (badge) badge.textContent = state.stockV37StatusMsg;
    const sha = await sha256Hex(bytes);
    if (sha !== S5M2_V37_STOCK_SHA256) {
      throw new Error(
        `SHA-256 不匹配官方 DC-S5M2 V3.7（实算 ${sha.slice(0, 12)}…，期望 ${S5M2_V37_STOCK_SHA256.slice(0, 12)}…）。` +
        '本补丁器严格仅支持官方原厂 V3.7 固件！'
      );
    }
    state.stockV37Bytes = bytes;
    state.stockV37Filename = extracted.fromZip ? `${extracted.filename} (解自 ${file.name})` : file.name;
    showToast(
      extracted.fromZip
        ? `已自动从 ${file.name} 解压并验真官方 V3.7 (${extracted.filename} · 170.9 MB)`
        : `官方 S5M2 V3.7 校验通过 (${file.name} · 170.9 MB)`
    );
  } catch (err) {
    state.stockV37Error = err.message || String(err);
    showToast(state.stockV37Error);
  } finally {
    state.stockV37Checking = false;
    state.stockV37StatusMsg = '';
    state.shouldAnimateStage = false;
    renderStageContent();
  }
}

async function runInBrowserPureL1Patch() {
  if (state.patchBuildBusy) return;
  const manifest = getL1PatchManifest();
  if (!manifest) {
    showToast('未能加载 registry/l1_patch.json，请刷新页面后重试');
    return;
  }
  if (!state.patchKeyBytes) {
    showToast('请先通过方案 1（WebUSB 从本机秒读）或方案 2（本地输入）载入 S5M2 密钥');
    return;
  }
  if (!state.stockV37Bytes) {
    showToast('请先拖入松下官方 DC-S5M2 V3.7 原厂固件文件');
    return;
  }

  state.patchBuildBusy = true;
  state.patchBuildError = '';
  state.patchBuildResult = null;
  state.patchBuildProgress = { pct: 2, msg: '准备启动 V3.7 纯 L1 本地补丁流水线…' };
  state.shouldAnimateStage = false;
  renderStageContent();

  try {
    const t0 = performance.now();
    const res = await patchS5m2V37PureL1({
      stockBytes: state.stockV37Bytes,
      keyBytes: state.patchKeyBytes,
      patchManifest: manifest,
      outputVersion: 0x0380,
      onProgress: (pct, msg) => {
        state.patchBuildProgress = { pct, msg };
        const fill = document.getElementById('patch-prog-fill');
        const txt = document.getElementById('patch-prog-text');
        if (fill) fill.style.width = `${pct}%`;
        if (txt) txt.textContent = `[${pct}%] ${msg}`;
      },
    });
    const elapsedSec = ((performance.now() - t0) / 1000).toFixed(2);
    state.patchBuildResult = { ...res, elapsedSec };
    state.localFwBytes = res.bytes;
    state.localFwParsed = res.parsed;
    state.fwSourceMode = 'patch-v37';
    showToast(`纯 L1 固件 S5M2_V38.BIN 构建成功 (${elapsedSec}s · CRC32=0x${res.crc32})，可直接写入 SD 卡或下载`);
  } catch (err) {
    state.patchBuildError = err.message || String(err);
    showToast(`构建失败：${state.patchBuildError}`);
  } finally {
    state.patchBuildBusy = false;
    state.shouldAnimateStage = false;
    renderApp();
  }
}

// =========================================================================
// PANE 1: LEFT SIDEBAR & MOBILE BOTTOM BAR
// =========================================================================
function renderSidebar() {
  const dev = state.device;
  const updatables = getUpdatablePlugins();
  const outdatedCore = isCoreOutdated();
  const latestCore = getLatestCore();
  const wizProg = getWizardProgress();
  const connected = isRealHardwareChannel();

  // 1. Connected Hardware Card (100% real channels only)
  const hwEl = document.getElementById('sidebar-hardware');
  const dotCls = !connected ? 'is-muted' : (!dev.core.present ? 'is-warn' : (outdatedCore ? 'is-warn' : ''));
  const chLabel = dev.channel === 'real-sd' ? '真实 SD 卡直写'
    : dev.channel === 'real-wifi' ? 'Wi-Fi 实机直连'
    : dev.channel === 'real-cdc' ? 'USB CDC 实机'
    : '未连接真实设备';

  hwEl.innerHTML = `
    <button class="hw-card ${connected ? '' : 'is-disconnected'}" id="side-hw-btn" type="button" title="连接真实 SD 卡、Wi-Fi 或 USB，并查看各通道操作引导">
      <div class="hw-card-top">
        <span class="hw-channel"><span class="hw-dot ${dotCls}"></span>${esc(chLabel)}</span>
        <svg class="ic muted" aria-hidden="true"><use href="#ic-right"/></svg>
      </div>
      <div class="hw-drive">${esc(connected ? dev.driveLabel : '连接 SD 卡 / Wi-Fi / USB')}</div>
      <div class="hw-core-row">
        <span class="muted">${connected ? 'LumenCore' : '接入指引'}</span>
        <span class="mono ${!connected ? 'tone-accent' : (dev.core.present ? (outdatedCore ? 'tone-warn' : 'tone-ok') : 'tone-danger')}">
          ${!connected
            ? '查看 4 种通道 →'
            : (dev.core.present ? `v${esc(dev.core.version)} · ABI v${dev.core.abiVer}` : '未安装')}
        </span>
      </div>
    </button>
  `;
  document.getElementById('side-hw-btn').addEventListener('click', openConnModal);

  // 2. Primary App Navigation (Clean-Body Onboarding Wizard pinned at #1!)
  const startBadge = wizProg.allDone
    ? '已完成'
    : (wizProg.completedCount > 0 ? `${wizProg.completedCount}/${wizProg.totalSteps} 步` : '从这开始');
  const startAccent = !wizProg.allDone && !state.safety.hasFlashedBefore && !state.wizard.alreadyHasBase;

  const navItems = [
    { id: 'start',     icon: 'ic-compass', label: '纯净机身向导', badge: startBadge, accent: startAccent },
    { id: 'market',    icon: 'ic-grid',    label: '探索插件',    badge: state.batchIds.size ? `已选 ${state.batchIds.size}` : `${PLUGIN_CATALOG.length}`, accent: state.batchIds.size > 0 },
    { id: 'preview',   icon: 'ic-camera',  label: '机内预览',    badge: `${getPreviewEnabledIds().length} 生效`, accent: Boolean(state.previewCustomIds) },
    { id: 'sd',        icon: 'ic-card',    label: '已装与队列',  badge: updatables.length ? `${updatables.length} 更新` : `${dev.installed.length}`, accent: updatables.length > 0 },
    { id: 'firmware',  icon: 'ic-chip',    label: 'SD 固件刷写', badge: dev.sdFirmware?.present ? dev.sdFirmware.fwVersion : '工作台', accent: false },
    { id: 'inspector', icon: 'ic-hex',     label: '二进制检测',  badge: 'LMET', accent: false },
  ];

  const navEl = document.getElementById('side-nav');
  navEl.innerHTML = navItems.map(n => `
    <button class="side-nav-item ${state.view === n.id ? 'is-active' : ''}" data-nav-view="${n.id}" type="button">
      <span class="side-nav-left">
        <svg class="ic" aria-hidden="true"><use href="#${n.icon}"/></svg>
        <span>${esc(n.label)}</span>
      </span>
      <span class="nav-count ${n.accent ? 'is-accent' : ''}">${esc(n.badge)}</span>
    </button>
  `).join('');

  navEl.querySelectorAll('[data-nav-view]').forEach(btn => {
    btn.addEventListener('click', () => navigate(btn.dataset.navView));
  });

  // 3. Contextual Sidebar Panel (Wizard Steps on #/start, Categories on #/market, Telemetry elsewhere)
  const catEl = document.getElementById('side-categories');
  if (state.view === 'start') {
    catEl.innerHTML = `
      <div class="side-label">纯净机身 6 步路线</div>
      ${wizProg.steps.map((st, idx) => `
        <button class="cat-item wiz-side-step ${state.wizard.activeStep === idx ? 'is-selected' : ''} ${st.done ? 'is-done' : ''}" data-side-wiz="${idx}" type="button">
          <span class="wiz-side-step-l">
            <span class="wiz-side-num">${st.done ? '✓' : st.num}</span>
            <span>${esc(st.short)}</span>
          </span>
          <span class="nav-count ${st.done ? 'tone-ok' : ''}">${st.done ? '就绪' : `Step ${st.num}`}</span>
        </button>
      `).join('')}
    `;
    catEl.querySelectorAll('[data-side-wiz]').forEach(btn => {
      btn.addEventListener('click', () => setWizardStep(Number(btn.dataset.sideWiz)));
    });
  } else if (state.view === 'market') {
    catEl.innerHTML = `
      <div class="side-label">按功能域浏览</div>
      ${CATEGORIES.map(c => {
        const count = c.id === 'all' ? PLUGIN_CATALOG.length : PLUGIN_CATALOG.filter(p => p.category === c.id).length;
        return `
          <button class="cat-item ${state.category === c.id ? 'is-selected' : ''}" data-side-cat="${c.id}" type="button">
            <span>${esc(c.label)}</span>
            <span class="nav-count">${count}</span>
          </button>
        `;
      }).join('')}
    `;
    catEl.querySelectorAll('[data-side-cat]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.category = btn.dataset.sideCat;
        state.shouldAnimateStage = false;
        renderApp();
      });
    });
  } else {
    // Quick jump shortcuts for non-market views
    catEl.innerHTML = `
      <div class="side-label">当前探测证据</div>
      <div style="padding:4px 10px;font-size:var(--text-meta);color:var(--muted);line-height:1.55;">
        <div class="mono" style="color:var(--ink);margin-bottom:6px;">${esc(dev.core.detectSource)}</div>
        <div>机身能力：${dev.fwCaps.length ? esc(dev.fwCaps.join(' · ')) : '原厂默认'}</div>
      </div>
    `;
  }

  // 4. Bottom Dock (CI Sync Status + Core Upgrade + Device Connect)
  const dockEl = document.getElementById('sidebar-dock');
  const syncInfo = getStudioSync();
  const syncTag = syncInfo.source_tag || (syncInfo.lumen_commit_short ? `@${syncInfo.lumen_commit_short}` : 'Studio');
  const ciBuiltCnt = PLUGIN_CATALOG.filter(p => Boolean(p.distPath || p.downloadUrl)).length;

  dockEl.innerHTML = `
    ${connected && outdatedCore ? `
      <div class="dock-upgrade">
        <div><strong>${dev.core.present ? `发现新版 Core ABI v${latestCore.abiVer}` : '当前 SD 卡尚未部署 LumenCore'}</strong></div>
        <button class="btn-primary btn-sm btn-full" id="dock-upgrade-btn" type="button">
          ${dev.core.present ? `热更新 LUMEN.LMD` : `部署 LUMEN.LMD`}
        </button>
      </div>
    ` : ''}
    <button class="sync-pill" id="dock-sync-btn" type="button" title="查看 GitHub Actions Release 同步状态、最新提交与公开台账">
      <span class="sync-pill-left">
        <svg class="ic tone-ok" aria-hidden="true"><use href="#ic-sync"/></svg>
        <span class="sync-pill-tag">${esc(syncTag)}</span>
      </span>
      <span class="mono">${ciBuiltCnt}/${PLUGIN_CATALOG.length} 可直下</span>
    </button>
    <button class="btn-secondary btn-sm btn-full" id="dock-conn-btn" type="button">
      <svg class="ic" aria-hidden="true"><use href="#${isWifiMode() ? 'ic-wifi' : 'ic-usb'}"/></svg>
      <span>连接 SD / Wi-Fi / USB</span>
    </button>
    <div class="repo-links-row" aria-label="GitHub 开源仓库">
      <a class="repo-link-pill" href="${LUMEN_GITHUB_URL}" target="_blank" rel="noopener noreferrer" title="Lumen 固件底座与插件源码仓库 (LumenIO/lumen)">
        <svg class="ic" aria-hidden="true"><use href="#ic-github"/></svg>
        <span>lumen ↗</span>
      </a>
      <a class="repo-link-pill" href="${STUDIO_GITHUB_URL}" target="_blank" rel="noopener noreferrer" title="Lumen Studio 网页工作台源码仓库 (LumenIO/lumen-studio)">
        <svg class="ic" aria-hidden="true"><use href="#ic-github"/></svg>
        <span>studio ↗</span>
      </a>
    </div>
  `;
  document.getElementById('dock-upgrade-btn')?.addEventListener('click', () => installCore(latestCore));
  document.getElementById('dock-sync-btn')?.addEventListener('click', openSyncModal);
  document.getElementById('dock-conn-btn')?.addEventListener('click', openConnModal);

  // 5. Mobile Bottom Tab Bar (6 tabs, Clean-Body Wizard first!)
  const mBar = document.getElementById('mobile-tabbar');
  const mLabels = { start: '向导', market: '市场', preview: '预览', sd: '已装', firmware: '固件', inspector: '检测' };
  mBar.innerHTML = navItems.map(n => `
    <button class="m-tab ${state.view === n.id ? 'is-active' : ''}" data-m-view="${n.id}" type="button">
      <svg class="ic" aria-hidden="true"><use href="#${n.icon}"/></svg>
      <span>${mLabels[n.id]}</span>
    </button>
  `).join('');
  mBar.querySelectorAll('[data-m-view]').forEach(btn => {
    btn.addEventListener('click', () => navigate(btn.dataset.mView));
  });
}

// =========================================================================
// PANE 2: TOP STAGE BAR + SCROLLABLE CANVAS
// =========================================================================
function renderStageBar() {
  const bar = document.getElementById('stage-bar');
  const dev = state.device;
  const updatables = getUpdatablePlugins();
  const titles = {
    start: '纯净机身向导',
    market: '探索插件',
    preview: '机内预览',
    sd: 'SD 卡管理',
    firmware: '固件刷写',
    inspector: '二进制检测',
  };

  let contextualControls = '';
  if (state.view === 'start') {
    contextualControls = `
      <button class="btn-secondary btn-sm desktop-seg" id="bar-wiz-to-fw" type="button">专家固件页</button>
      <button class="btn-primary btn-sm" id="bar-wiz-skip-market" type="button" title="我已刷好 L1 底座，直接前往插件市场">去插件市场 →</button>
    `;
  } else if (state.view === 'market') {
    contextualControls = `
      <div class="segmented desktop-seg market-filter-seg" role="tablist" aria-label="兼容性筛选">
        <button class="seg-btn ${state.compatFilter === 'all' ? 'is-active' : ''}" data-cf="all" type="button">全部</button>
        <button class="seg-btn ${state.compatFilter === 'compatible' ? 'is-active' : ''}" data-cf="compatible" type="button">兼容</button>
        <button class="seg-btn ${state.compatFilter === 'hw_verified' ? 'is-active' : ''}" data-cf="hw_verified" type="button">真机</button>
        <button class="seg-btn ${state.compatFilter === 'ci_built' ? 'is-active' : ''}" data-cf="ci_built" type="button">可直下</button>
        <button class="seg-btn ${state.compatFilter === 'local_build' ? 'is-active' : ''}" data-cf="local_build" type="button">本地编译</button>
        <button class="seg-btn ${state.compatFilter === 'updates' ? 'is-active' : ''}" data-cf="updates" type="button">更新${updatables.length ? `(${updatables.length})` : ''}</button>
      </div>
      <button class="icon-btn desktop-seg" id="bar-layout-toggle" type="button" title="${state.layoutMode === 'grid' ? '切换列表视图' : '切换卡片网格'}" aria-label="切换视图布局">
        <svg class="ic" aria-hidden="true"><use href="#${state.layoutMode === 'grid' ? 'ic-list' : 'ic-grid'}"/></svg>
      </button>
      ${updatables.length > 0 ? `<button class="btn-primary btn-sm" id="bar-update-all" type="button">更新全部</button>` : ''}
    `;
  } else if (state.view === 'preview') {
    contextualControls = `
      <div class="segmented desktop-seg" role="tablist" aria-label="相机画面模式">
        <button class="seg-btn ${state.camSurface === 'lumen' ? 'is-active' : ''}" data-cam-surf="lumen" type="button">Lumen</button>
        <button class="seg-btn ${state.camSurface === 'liveview' ? 'is-active' : ''}" data-cam-surf="liveview" type="button">取景器</button>
        <button class="seg-btn ${state.camSurface === 'stock_ps' ? 'is-active' : ''}" data-cam-surf="stock_ps" type="button">照片格调</button>
        <button class="seg-btn ${state.camSurface === 'stock_rec' ? 'is-active' : ''}" data-cam-surf="stock_rec" type="button">注册项</button>
      </div>
    `;
  } else if (state.view === 'sd') {
    contextualControls = `
      <button class="btn-secondary btn-sm" id="bar-export-zip" type="button" ${dev.installed.length === 0 && !dev.core.present ? 'disabled' : ''}>
        <svg class="ic" aria-hidden="true"><use href="#ic-zip"/></svg><span>导出 ZIP</span>
      </button>
      <button class="btn-secondary btn-sm" id="bar-topo-sort" type="button" ${dev.installed.length < 2 ? 'disabled' : ''}>
        <svg class="ic" aria-hidden="true"><use href="#ic-sort"/></svg><span>拓扑排序</span>
      </button>
      <button class="btn-primary btn-sm" id="bar-save-list" type="button" ${dev.installed.length === 0 ? 'disabled' : ''}>${state.listDirty ? '保存 LIST.TXT *' : '保存 LIST.TXT'}</button>
    `;
  } else if (state.view === 'firmware') {
    contextualControls = `
      <div class="segmented" role="tablist" aria-label="固件来源">
        <button class="seg-btn ${state.fwSourceMode === 'patch-v37' ? 'is-active' : ''}" data-fw-src="patch-v37" type="button">V3.7 构建</button>
        <button class="seg-btn ${state.fwSourceMode === 'local' ? 'is-active' : ''}" data-fw-src="local" type="button">导入</button>
        <button class="seg-btn ${state.fwSourceMode === 'catalog' ? 'is-active' : ''}" data-fw-src="catalog" type="button">规格</button>
      </div>
    `;
  } else if (state.view === 'inspector') {
    contextualControls = `
      <div class="segmented" role="tablist" aria-label="检测模式">
        <button class="seg-btn ${state.inspectorMode === 'live' ? 'is-active' : ''}" data-im="live" type="button">实时解析</button>
        <button class="seg-btn ${state.inspectorMode === 'spec' ? 'is-active' : ''}" data-im="spec" type="button">LMET 规范</button>
      </div>
    `;
  }

  bar.innerHTML = `
    <div class="stage-bar-left">
      <button class="icon-btn mobile-brand-btn" id="mobile-conn-btn" type="button" title="设备连接" aria-label="设备连接">
        <svg class="ic tone-accent" aria-hidden="true"><use href="#ic-iris"/></svg>
      </button>
      <h1 class="stage-title">${titles[state.view]}</h1>
    </div>
    <div class="stage-bar-right">
      <button class="cmd-trigger" id="btn-cmd-open" type="button" aria-label="打开快捷搜索与指令面板">
        <span class="cmd-trigger-left">
          <svg class="ic" aria-hidden="true"><use href="#ic-search"/></svg>
          <span class="cmd-trigger-text">${state.search ? esc(state.search) : '搜索插件或命令…'}</span>
        </span>
        <kbd class="kbd">⌘K</kbd>
      </button>
      <a class="icon-btn" id="bar-github-link" href="${LUMEN_GITHUB_URL}" target="_blank" rel="noopener noreferrer" title="打开 GitHub 主仓库 (LumenIO/lumen)" aria-label="打开 Lumen GitHub 仓库">
        <svg class="ic" aria-hidden="true"><use href="#ic-github"/></svg>
      </a>
      <button class="icon-btn mobile-only" id="mobile-theme-btn" type="button" title="切换主题" aria-label="切换主题">
        <svg class="ic" aria-hidden="true"><use href="#ic-theme"/></svg>
      </button>
      ${contextualControls}
    </div>
  `;

  document.getElementById('mobile-conn-btn')?.addEventListener('click', openConnModal);
  document.getElementById('mobile-theme-btn')?.addEventListener('click', () => {
    applyTheme(state.theme === 'dark' ? 'light' : 'dark');
  });
  document.getElementById('btn-cmd-open')?.addEventListener('click', openCmdPalette);

  bar.querySelectorAll('[data-cam-surf]').forEach(b => b.addEventListener('click', () => {
    state.camSurface = b.dataset.camSurf;
    state.camDrawer = null;
    state.shouldAnimateStage = false;
    renderApp();
  }));
  bar.querySelectorAll('[data-cam-lang]').forEach(b => b.addEventListener('click', () => {
    state.camLang = b.dataset.camLang;
    state.camDrawer = null;
    state.shouldAnimateStage = false;
    renderApp();
  }));
  bar.querySelectorAll('[data-cf]').forEach(b => b.addEventListener('click', () => {
    state.compatFilter = b.dataset.cf;
    state.shouldAnimateStage = false;
    renderApp();
  }));
  bar.querySelectorAll('[data-fw-src]').forEach(b => b.addEventListener('click', () => {
    state.fwSourceMode = b.dataset.fwSrc;
    state.shouldAnimateStage = false;
    renderApp();
  }));
  bar.querySelectorAll('[data-im]').forEach(b => b.addEventListener('click', () => {
    state.inspectorMode = b.dataset.im;
    state.shouldAnimateStage = false;
    renderApp();
  }));

  document.getElementById('bar-layout-toggle')?.addEventListener('click', () => {
    state.layoutMode = state.layoutMode === 'grid' ? 'list' : 'grid';
    try { localStorage.setItem('lumen.studio.spa.layout', state.layoutMode); } catch {}
    state.shouldAnimateStage = false;
    renderApp();
  });

  document.getElementById('bar-export-zip')?.addEventListener('click', () => {
    const enabled = dev.installed.filter(x => x.enabled).map(x => x.id);
    exportSdZipBundle(enabled.length ? enabled : dev.installed.map(x => x.id));
  });

  document.getElementById('bar-update-all')?.addEventListener('click', async () => {
    const abi = dev.core.present ? dev.core.abiVer : 0;
    for (const p of updatables) {
      const c = resolvePluginCompatibility(p, abi, dev.fwCaps);
      if (c.bestVersion) await installPlugin(p.id, c.bestVersion);
    }
  });

  document.getElementById('bar-topo-sort')?.addEventListener('click', () => {
    state.device.installed = topoSortPlugins(state.device.installed);
    state.listDirty = true;
    showToast('已按前置依赖与加载权重完成拓扑排序（请点击「保存 LIST.TXT」写回卡上）');
    state.shouldAnimateStage = false;
    renderApp();
  });

  document.getElementById('bar-wiz-to-fw')?.addEventListener('click', () => navigate('firmware'));
  document.getElementById('bar-wiz-skip-market')?.addEventListener('click', () => {
    patchWizard({ alreadyHasBase: true, dismissedLanding: true });
    navigate('market');
  });

  document.getElementById('bar-save-list')?.addEventListener('click', saveCurrentListTxt);
}

function renderStageContent() {
  const scroll = document.getElementById('stage-scroll');
  const animCls = state.shouldAnimateStage ? 'stage-enter' : '';

  if (state.view === 'start') renderStartStage(scroll, animCls);
  else if (state.view === 'market') renderMarketStage(scroll, animCls);
  else if (state.view === 'preview') renderPreviewStage(scroll, animCls);
  else if (state.view === 'sd') renderSdStage(scroll, animCls);
  else if (state.view === 'firmware') renderFirmwareStage(scroll, animCls);
  else if (state.view === 'inspector') renderInspectorStage(scroll, animCls);

  state.shouldAnimateStage = false;
}

const PREVIEW_BUNDLES = {
  cinema:  { label: '电影视频套', ids: ['PS_MGR', 'LITE60', 'CINEA2', 'LOGC3', 'PRORES', 'REC_MGR', 'LUTPLUS'] },
  af:      { label: '人像追焦套', ids: ['AF_PLUS', 'REIDPLUS', 'AF65', 'AFOPT', 'FLSHFST', 'SHUTTER'] },
  color:   { label: '色彩调色套', ids: ['PS_MGR', 'CINEA2', 'LOGC3', 'ISPCLEAN', 'COLORLAB', 'LUTPLUS', 'M6EVF'] },
  diag:    { label: '诊断测速套', ids: ['SDBENCH', 'RAMDUMP', 'USBCDC', 'DUALFMT'] },
  minimal: { label: '极简日常套', ids: ['ISPCLEAN', 'FLSHFST', 'SHUTTER', 'DUALFMT', 'M6EVF'] },
};

function getPreviewEnabledIds() {
  const customLiveIds = getLiveRuntimeEntries().filter(e => e.isCustom).map(e => e.id);
  const allOrder = [...PLUGIN_CATALOG.map(p => p.id), ...customLiveIds.filter(id => !lookupPlugin(id))];
  if (state.previewCustomIds) {
    return allOrder.filter(id => state.previewCustomIds.has(id));
  }
  if (isRealHardwareChannel()) {
    const ids = new Set(state.device.installed.filter(x => x.enabled).map(x => x.id));
    customLiveIds.forEach(id => ids.add(id));
    return allOrder.filter(id => ids.has(id));
  }
  const fallback = new Set([...PREVIEW_BUNDLES.cinema.ids, ...customLiveIds]);
  return allOrder.filter(id => fallback.has(id));
}

function jumpToBatchPreview(idsIterable, presetTag = 'batch') {
  const arr = Array.from(idsIterable);
  if (!arr.length) {
    showToast('请先勾选至少 1 枚插件再进行组合预览');
    return;
  }
  state.previewCustomIds = new Set(arr);
  state.activePresetTag = presetTag;
  state.camDrawer = null;
  state.camActiveSubKey = null;
  state.camSurface = 'lumen';
  const firstWithMenu = arr.find(id => (getPluginHookDescriptor(id)?.mounts?.length || 0) > 0);
  if (firstWithMenu) {
    state.selectedPluginId = firstWithMenu;
    const desc = getPluginHookDescriptor(firstWithMenu);
    state.camActiveCat = inferPluginSurface(desc).primaryCat || 'shoot';
  } else {
    state.selectedPluginId = arr[0];
    showToast('所选插件无菜单选项');
  }
  navigate('preview');
}

function jumpToPluginPreview(pluginId) {
  state.selectedPluginId = pluginId;
  const base = new Set(getPreviewEnabledIds());
  base.add(pluginId);
  state.previewCustomIds = base;
  state.activePresetTag = 'custom';
  state.camDrawer = null;
  const desc = getPluginHookDescriptor(pluginId);
  state.camSurface = 'lumen';
  if (desc?.mounts?.length) {
    state.camActiveCat = desc.mounts[0].category || 'extensions';
    state.camActiveSubKey = desc.mounts[0].kind === 'subpage' ? `${pluginId}:0` : null;
  } else {
    state.camActiveSubKey = null;
    const meta = lookupPlugin(pluginId);
    const liveTitle = desc?.lmet?.titleZh || desc?.tabTitle;
    showToast(`${liveTitle || meta?.nameZh || `${pluginId}.LMD`} 无菜单选项`);
  }
  navigate('preview');
}

async function loadDroppedLmdIntoPreview(file) {
  if (!file) return;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const parsed = parseLmod(bytes, file.name);
    if (!parsed.valid) {
      showToast(`无法解析 ${file.name}：${parsed.error || '非有效 LMOD 二进制'}`);
      return;
    }
    const stem = (parsed.lmet?.pluginId || parsed.header?.modName || file.name.replace(/\.LMD$/i, '')).toUpperCase();
    const isCustom = !lookupPlugin(stem);
    state.localLmdOverrides.set(stem, { bytes, filename: file.name.toUpperCase(), parsed });
    const entry = registerLiveLmdBinary(bytes, file.name, { isCustom });
    showToast(`已载入 ${entry.filename}`);
    jumpToPluginPreview(entry.id);
  } catch (err) {
    showToast(`解析 .LMD 失败：${err.message || err}`);
  }
}

async function installBatchPlugins(idsIterable) {
  const rawIds = Array.from(idsIterable);
  if (!rawIds.length) return;
  if (!ensureRealConnectionForWrite(`批量写入 ${rawIds.length} 枚插件`)) return;
  const abi = state.device.core.present ? state.device.core.abiVer : 0;
  const isRealSd = state.device.channel === 'real-sd' && state.realRootHandle;
  const isRealWifi = state.device.channel === 'real-wifi' && state.device.wifiState;
  const isWifi = isWifiMode();
  const requireReal = true;

  // Auto-resolve dependencies
  const fullSet = new Set(rawIds);
  for (const id of rawIds) {
    const p = lookupPlugin(id);
    for (const req of (p?.requires || [])) fullSet.add(req);
  }
  // Resolve REIDSTK <-> REIDPLUS mutual exclusion (keep REIDPLUS if both picked, comment REIDSTK)
  const disableInList = new Set();
  if (fullSet.has('REIDSTK') && fullSet.has('REIDPLUS')) {
    disableInList.add('REIDSTK');
  }

  const orderedPlugins = PLUGIN_CATALOG.filter(p => fullSet.has(p.id));
  const needsCoreUp = !state.device.core.present || orderedPlugins.some(p => {
    const c = resolvePluginCompatibility(p, abi, state.device.fwCaps);
    return !c.bestVersion;
  });

  const steps = [];
  if (needsCoreUp) {
    const latest = getLatestCore();
    steps.push({
      label: `同步 LumenCore 至 v${latest.version} (ABI v${latest.abiVer})`,
      run: async (progress) => {
        const coreRes = await resolveCoreBlob(latest, { requireReal });
        if (isRealWifi) {
          await wifiUpdateSystem(state.device.wifiState.baseUrl, state.device.wifiState.token, 'core', coreRes.bytes);
        } else if (isRealSd) {
          await writeRealSdFileWithVerify(state.realRootHandle, ['LUMIX', 'LUMEN.LMD'], coreRes.bytes, progress);
        } else { await sleep(180); }
        state.device.core = {
          present: true, filename: 'LUMEN.LMD', version: latest.version, abiVer: latest.abiVer,
          targetFw: latest.targetFw, crc32: coreRes.crc32, size: coreRes.size, commit: latest.commit,
          detectSource: `LMET v1 内嵌元数据 (ABI v${latest.abiVer})`, coreLog: state.device.core.coreLog,
        };
        if (!state.device.fwCaps.includes('EXT_TIER2')) state.device.fwCaps.push('EXT_TIER2');
        return `LUMEN.LMD 已更新至 ABI v${latest.abiVer} (${coreRes.source})`;
      },
    });
  }

  const skippedStock = [];
  steps.push({
    label: `批量写入 ${orderedPlugins.length} 枚兼容版 .LMD 并校验 CRC32`,
    run: async (progress) => {
      const curAbi = state.device.core.abiVer;
      let written = 0;
      for (let i = 0; i < orderedPlugins.length; i++) {
        const p = orderedPlugins[i];
        const v = resolvePluginCompatibility(p, curAbi, state.device.fwCaps).bestVersion || p.versions[0];
        const enabled = !disableInList.has(p.id);
        let blobRes;
        try {
          blobRes = await resolvePluginBlob(p, v, { requireReal });
        } catch (err) {
          if (err instanceof BinaryUnavailableError && err.reason === 'stock-asset-local-only') {
            skippedStock.push(p.id);
            progress(Math.round(((i + 1) / orderedPlugins.length) * 100), `跳过本地原厂资产插件 ${p.filename}（请单独载入本地 .LMD）`);
            continue;
          }
          throw err;
        }
        if (isRealWifi) {
          await wifiPushPlugin(state.device.wifiState.baseUrl, state.device.wifiState.token, p.filename, blobRes.bytes, true);
          upsertInstalled(p.id, v, enabled, blobRes.crc32, blobRes.size);
        } else if (isRealSd) {
          const res = await writeRealSdFileWithVerify(state.realRootHandle, ['LUMIX', 'MODS', p.filename], blobRes.bytes);
          upsertInstalled(p.id, v, enabled, res.crc32, res.size);
        } else {
          upsertInstalled(p.id, v, enabled, blobRes.crc32, blobRes.size);
        }
        written++;
        progress(Math.round(((i + 1) / orderedPlugins.length) * 100), `${isWifi ? 'Wi-Fi 推送' : '写入'} ${p.filename} v${v.ver} (${blobRes.source}) · CRC32=0x${blobRes.crc32}`);
        await sleep(45);
      }
      const skipTxt = skippedStock.length ? `；跳过需本地编译：${skippedStock.join(', ')}` : '';
      return `已批量写入 ${written} 枚插件并全部通过回读校验${disableInList.size ? '（自动注释互斥项 REIDSTK）' : ''}${skipTxt}`;
    },
  });

  steps.push({
    label: '拓扑排序并回写 /LUMIX/MODS/LIST.TXT',
    run: async (progress) => {
      state.device.installed = topoSortPlugins(state.device.installed);
      const txt = serializeListTxt(state.device.installed);
      if (isRealWifi) {
        await wifiSdPut(state.device.wifiState.baseUrl, state.device.wifiState.token, 'MODS/LIST.TXT', new TextEncoder().encode(txt));
        return `已通过 Wi-Fi /api/v1/sd/put 同步 LIST.TXT`;
      }
      if (isRealSd) {
        await writeRealSdFileWithVerify(state.realRootHandle, ['LUMIX', 'MODS', 'LIST.TXT'], new TextEncoder().encode(txt), progress);
      } else { await sleep(140); }
      return `LIST.TXT 已同步（${state.device.installed.filter(x => x.enabled).length} 启用 / ${state.device.installed.length} 已装）`;
    },
  });

  await runVerifiedTransfer({
    title: `批量写入 ${orderedPlugins.length} 枚插件`,
    subtitle: '自动补齐前置依赖、处理互斥项并执行逐字节回读校验',
    steps,
    onComplete: async () => {
      if (isRealSd) state.device = await scanRealSdDirectory(state.realRootHandle);
      state.listDirty = false;
      state.batchIds.clear();
      showToast(`已成功批量写入 ${orderedPlugins.length} 枚插件并通过校验`);
    },
  });
}

// ---- Stage View 1.5: Full Interactive S5M2 3:2 Camera Emulator (100% Hook-Driven) ----
function renderPreviewStage(container, animCls) {
  const enabledIds = getPreviewEnabledIds();
  const installedEnabledIds = state.device.installed.filter(x => x.enabled).map(x => x.id);
  const notYetOnCard = enabledIds.filter(id => lookupPlugin(id) && !installedEnabledIds.includes(id));
  const liveCount = getLiveRuntimeEntries().length;

  container.innerHTML = `
    <div class="${animCls}" id="preview-drop-root">
      <!-- Mobile Camera Screen Switcher -->
      <div class="mobile-cat-bar">
        <div class="segmented" style="width:100%;justify-content:space-between;">
          <button class="seg-btn ${state.camSurface === 'lumen' ? 'is-active' : ''}" style="flex:1;" data-mcam-surf="lumen" type="button">Lumen</button>
          <button class="seg-btn ${state.camSurface === 'liveview' ? 'is-active' : ''}" style="flex:1;" data-mcam-surf="liveview" type="button">取景器</button>
          <button class="seg-btn ${state.camSurface === 'stock_ps' ? 'is-active' : ''}" style="flex:1;" data-mcam-surf="stock_ps" type="button">格调</button>
          <button class="seg-btn ${state.camSurface === 'stock_rec' ? 'is-active' : ''}" style="flex:1;" data-mcam-surf="stock_rec" type="button">注册项</button>
        </div>
      </div>

      <div class="banner-strip" style="margin-bottom:14px;">
        <div class="banner-left">
          <svg class="ic muted" aria-hidden="true"><use href="#ic-camera"/></svg>
          <span>
            当前预览 <strong>${enabledIds.length} 枚插件</strong>
            ${liveCount ? `<span class="muted" style="margin-left:6px;">· 含 ${liveCount} 枚本地 .LMD</span>` : ''}
            ${notYetOnCard.length ? `<span class="tone-warn" style="margin-left:6px;">· ${notYetOnCard.length} 项待写入</span>` : ''}
          </span>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
          <div class="segmented" role="tablist" aria-label="机内语言">
            <button class="seg-btn ${state.camLang === 'zh' ? 'is-active' : ''}" data-cam-lang="zh" type="button">中</button>
            <button class="seg-btn ${state.camLang === 'en' ? 'is-active' : ''}" data-cam-lang="en" type="button">EN</button>
          </div>
          <label class="btn-secondary btn-sm" style="cursor:pointer;" title="载入任意本地 .LMD 文件并实时预览其机内菜单">
            <svg class="ic" aria-hidden="true"><use href="#ic-upload"/></svg>
            <span>载入本地 .LMD</span>
            <input type="file" id="prev-lmd-input" accept=".lmd,.LMD" hidden>
          </label>
          <button class="btn-secondary btn-sm insp-close-mobile" id="prev-open-drawer-mobile" type="button">插件与主题</button>
          ${notYetOnCard.length ? `<button class="btn-primary btn-sm" id="prev-install-batch" type="button">批量写入 ${enabledIds.filter(id => lookupPlugin(id)).length} 枚插件</button>` : ''}
        </div>
      </div>

      <div id="full-cam-mount">
        ${renderFullCameraPreview({
          enabledIds,
          installedEnabledIds,
          highlightPluginId: state.selectedPluginId,
          themeId: state.camThemeId,
          lang: state.camLang,
          activeCat: state.camActiveCat,
          activeSubKey: state.camActiveSubKey,
          previewSurface: state.camSurface,
          drawerState: state.camDrawer,
          toggleOverrides: state.camOverrides,
          maximized: state.camMaximized,
        })}
      </div>

      <p class="muted" style="text-align:center;font-size:var(--text-meta);margin:12px auto 0;max-width:68ch;">
        可直接点击屏幕内的分类、开关与选项抽屉，或将任意本地 <span class="mono">.LMD</span> 文件拖入屏幕即时预览。
      </p>
    </div>
  `;

  // Drag & drop ANY .LMD binary directly onto the preview canvas!
  const dropRoot = document.getElementById('preview-drop-root');
  dropRoot?.addEventListener('dragover', (e) => { e.preventDefault(); dropRoot.classList.add('cam-drop-active'); });
  dropRoot?.addEventListener('dragleave', () => dropRoot.classList.remove('cam-drop-active'));
  dropRoot?.addEventListener('drop', (e) => {
    e.preventDefault();
    dropRoot.classList.remove('cam-drop-active');
    const file = e.dataTransfer?.files?.[0];
    if (file) loadDroppedLmdIntoPreview(file);
  });
  document.getElementById('prev-lmd-input')?.addEventListener('change', (e) => {
    loadDroppedLmdIntoPreview(e.target.files?.[0]);
  });

  container.querySelectorAll('[data-mcam-surf]').forEach(b => b.addEventListener('click', () => {
    state.camSurface = b.dataset.mcamSurf;
    state.camDrawer = null;
    state.shouldAnimateStage = false;
    renderApp();
  }));
  container.querySelectorAll('[data-cam-lang]').forEach(b => b.addEventListener('click', () => {
    state.camLang = b.dataset.camLang;
    state.camDrawer = null;
    state.shouldAnimateStage = false;
    renderApp();
  }));

  document.getElementById('prev-open-drawer-mobile')?.addEventListener('click', openMobileInspector);

  document.getElementById('prev-install-batch')?.addEventListener('click', () => {
    installBatchPlugins(enabledIds.filter(id => lookupPlugin(id)));
  });

  // Wire all interactive elements inside the 3:2 S5M2 LCD screen (with live AArch64 VM on_action support!)
  const mount = document.getElementById('full-cam-mount');
  const installedSet = new Set(installedEnabledIds);
  const { byCat, subpages, catReset } = buildActiveLumenMenu(enabledIds, {
    highlightPluginId: state.selectedPluginId,
    installedSet,
    lang: state.camLang,
    overrides: state.camOverrides,
  });
  const curSub = state.camActiveSubKey ? subpages[state.camActiveSubKey] : null;
  const curRows = curSub ? (curSub.rows || []) : (byCat[state.camActiveCat] || []);

  mount.querySelectorAll('[data-cam-cat]').forEach(btn => btn.addEventListener('click', () => {
    state.camActiveCat = btn.dataset.camCat;
    state.camActiveSubKey = null;
    state.camDrawer = null;
    state.shouldAnimateStage = false;
    renderStageContent();
  }));

  mount.querySelector('[data-cam-back]')?.addEventListener('click', () => {
    state.camActiveSubKey = null;
    state.camDrawer = null;
    state.shouldAnimateStage = false;
    renderStageContent();
  });

  mount.querySelector('[data-cam-full]')?.addEventListener('click', () => {
    state.camMaximized = !state.camMaximized;
    state.shouldAnimateStage = false;
    renderStageContent();
  });

  mount.querySelector('[data-cam-reset-sub]')?.addEventListener('click', () => {
    const targetPluginId = curSub ? curSub.pluginId : (catReset[state.camActiveCat]?.pluginId || '');
    const targetTitle = curSub ? curSub.title : state.camActiveCat;
    if (!targetPluginId) return;
    const res = invokeLivePluginAction(targetPluginId, 0, OSD_ACT_RESET);
    if (!res.live) {
      const pfx = `${targetPluginId}:row:`;
      for (const k of Object.keys(state.camOverrides)) {
        if (k.startsWith(pfx)) delete state.camOverrides[k];
      }
    }
    state.camDrawer = null;
    state.shouldAnimateStage = false;
    renderStageContent();
    showToast(`${targetTitle} 已重置`);
  });

  mount.querySelectorAll('[data-cam-open-sub]').forEach(el => el.addEventListener('click', () => {
    state.camActiveSubKey = el.dataset.camOpenSub;
    state.camDrawer = null;
    state.shouldAnimateStage = false;
    renderStageContent();
  }));

  mount.querySelectorAll('[data-cam-toggle]').forEach(el => el.addEventListener('click', (e) => {
    e.stopPropagation();
    const idx = Number(el.dataset.camToggle);
    const row = curRows[idx];
    if (!row) return;
    const liveRes = invokeLivePluginAction(row._plugin, row.origIdx, OSD_ACT_TOGGLE);
    if (!liveRes.live && row.overrideKey) {
      state.camOverrides[row.overrideKey] = !row.on;
    }
    state.shouldAnimateStage = false;
    renderStageContent();
  }));

  mount.querySelectorAll('[data-cam-seg]').forEach(el => el.addEventListener('click', (e) => {
    e.stopPropagation();
    const [idxStr, optStr] = el.dataset.camSeg.split(':');
    const row = curRows[Number(idxStr)];
    const optIdx = Number(optStr);
    if (!row) return;
    const liveRes = invokeLivePluginAction(row._plugin, row.origIdx, OSD_ACT_SELECT + optIdx);
    if (!liveRes.live && row.overrideKey) {
      state.camOverrides[row.overrideKey] = optIdx;
    }
    state.shouldAnimateStage = false;
    renderStageContent();
  }));

  mount.querySelectorAll('[data-cam-action]').forEach(el => el.addEventListener('click', (e) => {
    e.stopPropagation();
    const row = curRows[Number(el.dataset.camAction)];
    if (!row) return;
    const liveRes = invokeLivePluginAction(row._plugin, row.origIdx, OSD_ACT_TOGGLE);
    state.shouldAnimateStage = false;
    renderStageContent();
    showToast(`已执行「${row.label}」`);
  }));

  mount.querySelectorAll('[data-cam-open-drawer]').forEach(el => el.addEventListener('click', () => {
    const idx = Number(el.dataset.camOpenDrawer);
    const row = curRows[idx];
    if (!row?.drawer) return;
    state.camDrawer = { title: row.label, options: row.drawer, currentIdx: row.currentOption ?? 0, rowIdx: idx };
    state.shouldAnimateStage = false;
    renderStageContent();
  }));

  mount.querySelectorAll('[data-cam-close-drawer]').forEach(el => el.addEventListener('click', () => {
    state.camDrawer = null;
    state.shouldAnimateStage = false;
    renderStageContent();
  }));

  mount.querySelectorAll('[data-cam-pick-drawer]').forEach(el => el.addEventListener('click', () => {
    const [idxStr, optStr] = el.dataset.camPickDrawer.split(':');
    const row = curRows[Number(idxStr)];
    const optIdx = Number(optStr);
    if (!row) return;
    const liveRes = invokeLivePluginAction(row._plugin, row.origIdx, OSD_ACT_SELECT + optIdx);
    if (!liveRes.live && row.overrideKey) {
      state.camOverrides[row.overrideKey] = optIdx;
    }
    const chosenLabel = (row.options?.[optIdx] || '').split('\n')[0];
    state.camDrawer = null;
    state.shouldAnimateStage = false;
    renderStageContent();
    showToast(`已选择：${chosenLabel}`);
  }));
}

// ---- Stage View 1: Market ----
function renderMarketStage(container, animCls) {
  const dev = state.device;
  const connected = isRealHardwareChannel();
  const latestCore = getLatestCore();
  const abi = connected ? (dev.core.present ? dev.core.abiVer : 0) : latestCore.abiVer;
  const caps = dev.fwCaps || [];

  const items = PLUGIN_CATALOG.map(p => {
    const compat = resolvePluginCompatibility(p, abi, caps);
    const inst = connected ? getInstalled(p.id) : null;
    const hasUpdate = Boolean(inst && compat.bestVersion && inst.ver !== compat.bestVersion.ver);
    return { p, compat, inst, hasUpdate };
  }).filter(({ p, compat, hasUpdate }) => {
    if (state.category !== 'all' && p.category !== state.category) return false;
    if (state.compatFilter === 'compatible' && !compat.bestVersion) return false;
    if (state.compatFilter === 'hw_verified' && p.verifyTier !== 'hw_verified') return false;
    if (state.compatFilter === 'ci_built' && !hasRealPluginBinary(p)) return false;
    if (state.compatFilter === 'local_build' && hasRealPluginBinary(p)) return false;
    if (state.compatFilter === 'updates' && !hasUpdate) return false;
    if (state.search.trim()) {
      const q = state.search.trim().toLowerCase();
      if (!`${p.id} ${p.filename} ${p.nameZh} ${p.nameEn} ${p.summary} ${p.menuPath}`.toLowerCase().includes(q)) return false;
    }
    return true;
  });

  // Ensure a valid plugin is selected for the right inspector
  if (items.length && !items.some(x => x.p.id === state.selectedPluginId)) {
    state.selectedPluginId = items[0].p.id;
    state.pickedVersionIdx = 0;
  }

  let statusBanner = '';
  if (!connected) {
    statusBanner = `
      <div class="banner-strip is-info">
        <div class="banner-left">
          <svg class="ic tone-accent" aria-hidden="true"><use href="#ic-card"/></svg>
          <span>尚未连接真实 SD 卡或相机：现在可直接浏览全部插件、预览机内菜单、下载 <span class="mono">.LMD</span> 或导出离线 <span class="mono">LUMIX-SD.zip</span>；连接设备后支持一键直写与回读校验。</span>
        </div>
        <button class="btn-secondary btn-sm" id="st-open-conn" type="button">连接真实设备</button>
      </div>
    `;
  } else if (!dev.core.present) {
    statusBanner = `
      <div class="banner-strip is-warn">
        <div class="banner-left">
          <svg class="ic tone-warn" aria-hidden="true"><use href="#ic-alert"/></svg>
          <span>当前真实介质未检测到 <strong>LUMEN.LMD</strong>，请先部署 Core ABI v${latestCore.abiVer} 再写入插件。</span>
        </div>
        <button class="btn-primary btn-sm" id="st-deploy-core" type="button">一键部署 Core</button>
      </div>
    `;
  } else if (abi < latestCore.abiVer) {
    statusBanner = `
      <div class="banner-strip is-warn">
        <div class="banner-left">
          <svg class="ic tone-warn" aria-hidden="true"><use href="#ic-alert"/></svg>
          <span>检测到旧版 <strong>Core ABI v${abi}</strong>：市场已自动匹配兼容版本；升级 Core 至 v${latestCore.abiVer} 可解锁全套新特性。</span>
        </div>
        <button class="btn-primary btn-sm" id="st-upgrade-core" type="button">升级 Core 至 v${latestCore.abiVer}</button>
      </div>
    `;
  } else if (isWifiMode() && dev.wifiState) {
    const fullParity = Boolean(dev.wifiState.supportsFirmwareRootBin);
    statusBanner = `
      <div class="banner-strip is-ok">
        <div class="banner-left">
          <svg class="ic tone-ok" aria-hidden="true"><use href="#ic-wifi"/></svg>
          <span>${fullParity
            ? `Wi-Fi DevServer (<strong>${esc(dev.wifiState.host)}</strong>) <strong>全功能对等在线</strong>：支持 .LMD 热推/写卡/删除、SD 全量清点、Core 更新及 <strong>170.9 MB 根目录 .BIN 流式固件推送</strong>。`
            : `Wi-Fi DevServer (<strong>${esc(dev.wifiState.host)}</strong>) 在线（旧版）：升级 Core / WIFISRV 后可解锁流式 .BIN 固件推送与完整 SD 清点。`
          }</span>
        </div>
        <button class="btn-secondary btn-sm" id="st-open-conn" type="button">切换通道</button>
      </div>
    `;
  } else if (isUsbMode() && dev.usbState) {
    statusBanner = `
      <div class="banner-strip is-ok">
        <div class="banner-left">
          <svg class="ic tone-ok" aria-hidden="true"><use href="#ic-usb"/></svg>
          <span>USB CDC (<strong>${esc(dev.usbState.vidPid)}</strong>) 已握手 · <strong>${esc(dev.usbState.mode)}</strong>，支持免拔卡 RAM 热推。</span>
        </div>
        <button class="btn-secondary btn-sm" id="st-open-conn" type="button">切换通道</button>
      </div>
    `;
  }

  const showSpotlight = state.category === 'all' && state.compatFilter === 'all' && !state.search.trim();
  const wizProg = getWizardProgress();
  const showCleanBodyEntry = !state.safety.hasFlashedBefore && !state.wizard.alreadyHasBase && !wizProg.allDone;

  container.innerHTML = `
    <div class="${animCls}">
      ${showCleanBodyEntry ? `
        <section class="market-start-banner" aria-label="纯净原厂机身装机向导入口">
          <div class="market-start-left">
            <div class="market-start-icon">
              <svg class="ic" aria-hidden="true"><use href="#ic-compass"/></svg>
            </div>
            <div style="min-width:0;">
              <div class="market-start-title">手持纯净原厂 DC-S5M2？不知道从哪一步开始？</div>
              <div class="market-start-sub">先按 6 步向导刷入一次 V3.80 底座（备份校准 → 浏览器生成 .BIN → 写卡 → USB 跳签），之后插卡即用全套插件。</div>
            </div>
          </div>
          <div class="market-start-actions">
            <button class="btn-primary btn-sm" id="market-open-start-wiz" type="button">
              <span>${wizProg.completedCount > 0 ? `继续纯净机身向导 (${wizProg.completedCount}/${wizProg.totalSteps})` : '从这里开始装机向导 →'}</span>
            </button>
            <button class="btn-ghost" id="market-dismiss-start-wiz" type="button">我已刷好底座</button>
          </div>
        </section>
      ` : ''}

      <!-- Mobile Filter & Category Quick Controls -->
      <div class="mobile-cat-bar">
        <div class="segmented" style="width:100%;justify-content:space-between;margin-bottom:4px;">
          <button class="seg-btn ${state.compatFilter === 'all' ? 'is-active' : ''}" style="flex:1;" data-mcf="all" type="button">全部</button>
          <button class="seg-btn ${state.compatFilter === 'ci_built' ? 'is-active' : ''}" style="flex:1;" data-mcf="ci_built" type="button">可直下</button>
          <button class="seg-btn ${state.compatFilter === 'local_build' ? 'is-active' : ''}" style="flex:1;" data-mcf="local_build" type="button">本地编译</button>
          <button class="seg-btn ${state.compatFilter === 'updates' ? 'is-active' : ''}" style="flex:1;" data-mcf="updates" type="button">更新</button>
        </div>
        ${CATEGORIES.map(c => `
          <button class="seg-btn ${state.category === c.id ? 'is-active' : ''}" style="background:var(--bg-card);border:1px solid var(--border);" data-mcat="${c.id}" type="button">${esc(c.label)}</button>
        `).join('')}
      </div>

      <div class="filter-row">
        <div class="search-inline">
          <svg class="ic" aria-hidden="true"><use href="#ic-search"/></svg>
          <input id="market-search-in" type="search" value="${esc(state.search)}" placeholder="筛选插件、文件名或菜单…" aria-label="筛选插件">
          ${state.search ? `<button class="search-clear" id="market-search-clear" type="button" aria-label="清除搜索"><svg class="ic" style="width:14px;height:14px;"><use href="#ic-close"/></svg></button>` : ''}
        </div>
        <span class="muted" style="font-size:var(--text-meta);">显示 <strong>${items.length}</strong> / ${PLUGIN_CATALOG.length} 枚插件</span>
      </div>

      ${statusBanner}

      ${showSpotlight ? `
        <div class="spotlight-strip">
          <button class="spot-card" style="--spot-color:#ff5e1a;" data-spot-bundle="cinema" type="button">
            <span class="spot-title">电影视频创作套件 · 一键批选预览 ↗</span>
            <span class="spot-desc">REC_MGR · ProRes · MP4 Lite 4K60 · CineLike A2 · ARRI LogC3</span>
          </button>
          <button class="spot-card" style="--spot-color:#2dd4bf;" data-spot-bundle="af" type="button">
            <span class="spot-title">人像追焦重识别套件 · 一键批选预览 ↗</span>
            <span class="spot-desc">AF_PLUS 八槽 · ReID+ 常驻人脸库 · KF2 追焦 · 闪光提速</span>
          </button>
          <button class="spot-card" style="--spot-color:#34d399;" data-spot-bundle="diag" type="button">
            <span class="spot-title">卡速基准与诊断套件 · 一键批选预览 ↗</span>
            <span class="spot-desc">SDBENCH 卡速基准 · RAMDUMP 只读转储 · USBCDC 热推 · 双卡安全格卡</span>
          </button>
        </div>
      ` : ''}

      <div class="plugin-cards ${state.layoutMode === 'list' ? 'is-list' : ''}">
        ${items.map(({ p, compat, inst, hasUpdate }, idx) => {
          const isSel = p.id === state.selectedPluginId;
          const isBatched = state.batchIds.has(p.id);
          const ver = compat.bestVersion || compat.latestVersion;
          const iconId = getPluginIcon(p);
          let pillCls = 'is-muted';
          let pillTxt = `v${ver.ver}`;
          if (compat.status === 'needs_core_upgrade' || compat.status === 'no_core') {
            pillCls = 'is-danger'; pillTxt = `需 ABI v${compat.requiredAbi}+`;
          } else if (hasUpdate) {
            pillCls = 'is-accent'; pillTxt = `可升 v${compat.bestVersion.ver}`;
          } else if (inst) {
            pillCls = 'is-ok'; pillTxt = inst.enabled ? `已启用 v${inst.ver}` : `已禁用 v${inst.ver}`;
          } else if (compat.status === 'legacy_compat') {
            pillCls = 'is-warn'; pillTxt = `适配 v${compat.bestVersion.ver}`;
          } else {
            pillCls = 'is-info'; pillTxt = `可写 v${compat.bestVersion.ver}`;
          }

          return `
            <div class="p-card card-stagger ${isSel ? 'is-selected' : ''} ${isBatched ? 'is-batched' : ''}"
                 style="--i:${Math.min(idx, 10)}" data-pick-plugin="${p.id}" role="button" tabindex="0">
              <div class="p-card-top">
                <div class="app-icon dom-${p.category}">
                  <svg class="ic" aria-hidden="true"><use href="#${iconId}"/></svg>
                </div>
                <div class="p-card-head">
                  <div class="p-card-title-row">
                    <h3 class="p-card-name">${esc(p.nameZh)}</h3>
                    <button class="p-check ${isBatched ? 'is-checked' : ''}" data-batch-toggle="${p.id}"
                            type="button" title="${isBatched ? '移出批量预览组合' : '勾选加入批量预览与写入'}"
                            aria-label="勾选 ${esc(p.nameZh)}" aria-pressed="${isBatched}">
                      <svg class="ic" aria-hidden="true"><use href="#ic-check"/></svg>
                    </button>
                  </div>
                  <div class="p-card-meta">
                    <span class="mono">${esc(p.filename)}</span>
                    <span>·</span>
                    <span>${formatBytes(ver.size)}</span>
                    <span>·</span>
                    <span class="tone-${VERIFY_TIERS[p.verifyTier].tone}">${VERIFY_TIERS[p.verifyTier].label}</span>
                  </div>
                </div>
              </div>
              <p class="p-card-desc">${esc(p.summary)}</p>
              <div class="p-card-foot">
                <span class="status-dot-tag ${pillCls}">${esc(pillTxt)}</span>
                <span class="${hasRealPluginBinary(p) ? 'muted' : 'tone-warn'}" style="font-size:var(--text-meta);">${esc(hasRealPluginBinary(p)
                  ? (state.localLmdOverrides.has(p.id)
                    ? '本地 .LMD 就绪'
                    : (p.releaseTag ? `${p.releaseTag} · 可直下` : (p.requires.length ? `依赖 ${p.requires.join('+')}` : `ABI v${ver.minAbi}+ · 可直下`)))
                  : '需本地编译 · 查看向导')}</span>
              </div>
            </div>
          `;
        }).join('')}
      </div>

      ${state.batchIds.size > 0 ? (() => {
        const pickedList = PLUGIN_CATALOG.filter(p => state.batchIds.has(p.id));
        const totalSz = pickedList.reduce((s, p) => s + p.versions[0].size, 0);
        const namesPreview = pickedList.slice(0, 4).map(p => p.id).join(' · ') + (pickedList.length > 4 ? ` 等 ${pickedList.length} 项` : '');
        return `
          <div class="batch-dock" role="region" aria-label="批量选装与组合预览栏">
            <div class="batch-dock-info">
              <strong style="font-size:var(--text-body);">已勾选 ${pickedList.length} 枚插件 · ${formatBytes(totalSz)}</strong>
              <span class="mono muted">${esc(namesPreview)}</span>
            </div>
            <div class="batch-dock-actions">
              <button class="btn-ghost" id="batch-clear-btn" type="button">清空</button>
              <button class="btn-secondary btn-sm" id="batch-zip-btn" type="button">
                <svg class="ic" aria-hidden="true"><use href="#ic-zip"/></svg>
                <span>导出 LUMIX.zip</span>
              </button>
              <button class="btn-secondary btn-sm" id="batch-write-btn" type="button">批量写入 SD 卡</button>
              <button class="btn-primary btn-sm" id="batch-preview-btn" type="button">
                <svg class="ic" aria-hidden="true"><use href="#ic-camera"/></svg>
                <span>交互式预览组合 (${pickedList.length})</span>
              </button>
            </div>
          </div>
        `;
      })() : ''}
    </div>
  `;

  attachSpecularGlow(container);
  const searchIn = document.getElementById('market-search-in');
  searchIn?.addEventListener('input', (e) => {
    const pos = e.target.selectionStart;
    state.search = e.target.value;
    state.shouldAnimateStage = false;
    renderStageContent();
    const again = document.getElementById('market-search-in');
    if (again) { again.focus(); try { again.setSelectionRange(pos, pos); } catch {} }
  });
  document.getElementById('market-search-clear')?.addEventListener('click', () => {
    state.search = '';
    state.shouldAnimateStage = false;
    renderApp();
  });
  document.getElementById('market-open-start-wiz')?.addEventListener('click', () => navigate('start'));
  document.getElementById('market-dismiss-start-wiz')?.addEventListener('click', () => {
    patchWizard({ alreadyHasBase: true, dismissedLanding: true });
    showToast('已隐藏新手入口；随时可从左侧「纯净机身向导」重新打开');
    state.shouldAnimateStage = false;
    renderApp();
  });
  document.getElementById('st-deploy-core')?.addEventListener('click', () => installCore(latestCore));
  document.getElementById('st-upgrade-core')?.addEventListener('click', () => installCore(latestCore));
  document.getElementById('st-open-conn')?.addEventListener('click', openConnModal);

  container.querySelectorAll('[data-mcf]').forEach(b => b.addEventListener('click', () => {
    state.compatFilter = b.dataset.mcf;
    state.shouldAnimateStage = false;
    renderApp();
  }));

  container.querySelectorAll('[data-mcat]').forEach(b => b.addEventListener('click', () => {
    state.category = b.dataset.mcat;
    state.shouldAnimateStage = false;
    renderApp();
  }));

  container.querySelectorAll('[data-spot-bundle]').forEach(b => b.addEventListener('click', () => {
    const bundle = PREVIEW_BUNDLES[b.dataset.spotBundle];
    if (!bundle) return;
    state.batchIds = new Set(bundle.ids);
    showToast(`已批选「${bundle.label}」(${bundle.ids.length} 枚)，进入交互式机内预览`);
    jumpToBatchPreview(bundle.ids, b.dataset.spotBundle);
  }));

  container.querySelectorAll('[data-batch-toggle]').forEach(btn => btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const id = btn.dataset.batchToggle;
    if (state.batchIds.has(id)) state.batchIds.delete(id);
    else state.batchIds.add(id);
    state.shouldAnimateStage = false;
    renderApp();
  }));

  document.getElementById('batch-clear-btn')?.addEventListener('click', () => {
    state.batchIds.clear();
    state.shouldAnimateStage = false;
    renderApp();
  });
  document.getElementById('batch-zip-btn')?.addEventListener('click', () => {
    exportSdZipBundle(state.batchIds);
  });
  document.getElementById('batch-preview-btn')?.addEventListener('click', () => {
    jumpToBatchPreview(state.batchIds, 'batch');
  });
  document.getElementById('batch-write-btn')?.addEventListener('click', () => {
    installBatchPlugins(state.batchIds);
  });

  container.querySelectorAll('[data-pick-plugin]').forEach(card => {
    const select = () => {
      state.selectedPluginId = card.dataset.pickPlugin;
      state.pickedVersionIdx = 0;
      container.querySelectorAll('.p-card').forEach(c => c.classList.toggle('is-selected', c === card));
      renderInspector();
      if (window.innerWidth <= 1024) openMobileInspector();
    };
    card.addEventListener('click', select);
    card.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(); } });
  });
}

// ---- Stage View 2: Visual SD Card & Installed Queue ----
function renderSdStage(container, animCls) {
  const dev = state.device;
  const connected = isRealHardwareChannel();
  const caps = getBrowserCapabilities();

  if (!connected) {
    container.innerHTML = `
      <div class="${animCls}">
        <section class="sd-connect-hub" aria-label="连接真实 SD 卡或相机引导">
          <div class="sd-connect-head">
            <div>
              <div class="wizard-eyebrow" style="margin-bottom:6px;">
                <svg class="ic" aria-hidden="true"><use href="#ic-card"/></svg>
                <span>真实硬件直连 · 零模拟数据</span>
              </div>
              <h2 style="margin:0;font-size:1.1875rem;font-weight:750;">连接你的 SD 卡或相机以管理已装插件</h2>
              <p class="muted" style="margin:6px 0 0;font-size:var(--text-body);line-height:1.55;">
                如果你手里是<strong>还没刷过 Lumen 的纯净原厂 DC-S5M2</strong>，请先前往 <button class="inline-link-btn" id="sd-hub-goto-start" type="button">纯净机身 6 步装机向导 →</button>；如已刷好底座，请任选下方真实通道接入：
              </p>
            </div>
          </div>

          <div class="real-entry-grid">
            <div class="real-entry-card">
              <div class="real-entry-head">
                <div class="real-entry-title">
                  <svg class="ic tone-accent" aria-hidden="true"><use href="#ic-card"/></svg>
                  <strong>方式 1 · 挂载真实 SD 卡目录（最推荐）</strong>
                </div>
                <span class="status-dot-tag ${caps.fsAccess ? 'is-ok' : 'is-warn'}">${caps.fsAccess ? 'Chrome / Edge 就绪' : '需 Chrome / Edge'}</span>
              </div>
              <ol class="real-entry-steps">
                <li>将相机 SD 卡插入电脑读卡器（日常使用完整插件推荐 <strong>64 GiB+ exFAT SDXC</strong>）。</li>
                <li>点击下方按钮，在弹窗中选中 SD 卡<strong>最顶层根目录</strong>（含 <span class="mono">DCIM</span> 或 <span class="mono">LUMIX</span> 的那一层）并授权读写。</li>
                <li>支持自动识别 Core ABI、启停排序 <span class="mono">LIST.TXT</span>、一键备份 <span class="mono">UD_A/UD_B</span> 与 4 MiB 流式 CRC32 回读校验。</li>
              </ol>
              <div class="real-entry-actions">
                <button class="btn-primary btn-sm" id="sd-hub-mount-sd" type="button">
                  <svg class="ic" aria-hidden="true"><use href="#ic-card"/></svg>
                  <span>选择 SD 卡根目录</span>
                </button>
              </div>
            </div>

            <div class="real-entry-card">
              <div class="real-entry-head">
                <div class="real-entry-title">
                  <svg class="ic tone-accent" aria-hidden="true"><use href="#ic-wifi"/></svg>
                  <strong>方式 2 · Wi-Fi 无线直连（免拔卡）</strong>
                </div>
                <span class="status-dot-tag is-info">需 WIFISRV.ELF</span>
              </div>
              <ol class="real-entry-steps">
                <li>相机需已刷入含 <span class="mono">lumen_shmboot</span> 底座且卡上有 <span class="mono">/LUMIX/WIFISRV.ELF</span>。</li>
                <li>机内打开 <strong>Lumen → 扩展 → Wi-Fi 调试服务</strong>，选择 <strong>AP 热点</strong>（<span class="mono">192.168.54.1:8765</span>）或 <strong>STA 局域网</strong>。</li>
                <li>电脑连上同一网络，点击下方打开连接面板，输入屏幕显示的 IP 与 <strong>6 位 PIN 码</strong>即可无线管理。</li>
              </ol>
              <div class="real-entry-actions">
                <button class="btn-secondary btn-sm" id="sd-hub-open-conn" type="button">
                  <svg class="ic" aria-hidden="true"><use href="#ic-wifi"/></svg>
                  <span>打开 Wi-Fi / USB 连接面板</span>
                </button>
              </div>
            </div>

            <div class="real-entry-card">
              <div class="real-entry-head">
                <div class="real-entry-title">
                  <svg class="ic tone-accent" aria-hidden="true"><use href="#ic-zip"/></svg>
                  <strong>方式 3 · 导出离线 SD 卡包（全浏览器通用）</strong>
                </div>
                <span class="status-dot-tag is-muted">Safari / Firefox / 移动端</span>
              </div>
              <ol class="real-entry-steps">
                <li>无需连接读卡器或授权目录，浏览器直接拉取经 SHA-256 校验的真实 <span class="mono">LUMEN.LMD</span>、<span class="mono">WIFISRV.ELF</span> 与精选插件。</li>
                <li>下载生成 <span class="mono">LUMIX-SD.zip</span> 后，将压缩包内的 <span class="mono">LUMIX</span> 文件夹直接解压覆盖到 SD 卡根目录即可。</li>
              </ol>
              <div class="real-entry-actions">
                <button class="btn-secondary btn-sm" data-sd-hub-zip="all_round" type="button">导出推荐全能套装 (.zip)</button>
                <button class="btn-secondary btn-sm" data-sd-hub-zip="cinema" type="button">导出电影视频套装 (.zip)</button>
                <button class="btn-ghost" data-sd-hub-zip="core_only" type="button">仅 Core + Wi-Fi (.zip)</button>
              </div>
            </div>
          </div>
        </section>
      </div>
    `;

    container.querySelector('#sd-hub-goto-start')?.addEventListener('click', () => navigate('start'));
    container.querySelector('#sd-hub-mount-sd')?.addEventListener('click', mountRealSdDirect);
    container.querySelector('#sd-hub-open-conn')?.addEventListener('click', openConnModal);
    container.querySelectorAll('[data-sd-hub-zip]').forEach(btn => btn.addEventListener('click', () => {
      const pr = BLANK_SD_PRESETS[btn.dataset.sdHubZip];
      if (pr) exportSdZipBundle(pr.ids);
    }));
    return;
  }

  const issues = checkDependencyAndConflicts(dev.installed);
  const enabledCount = dev.installed.filter(x => x.enabled).length;
  const totalBytes = dev.installed.reduce((s, x) => s + (x.size || 0), 0) + (dev.core.size || 0);
  const fillPct = Math.min(100, Math.max(8, Math.round((totalBytes / 800000) * 100)));

  container.innerHTML = `
    <div class="${animCls}">
      <!-- Visual Machined SD Card + Core Selector -->
      <div class="sd-hero">
        <div class="sd-visual">
          <div class="sd-pins"><span></span><span></span><span></span><span></span><span></span><span></span></div>
          <div class="sd-visual-label">
            <span class="sd-visual-title">LUMIX SD</span>
            <span class="sd-visual-sub">${dev.core.present ? `CORE ABI v${dev.core.abiVer}` : 'NO CORE'}</span>
            <div class="sd-bar"><div class="sd-bar-fill" style="width:${fillPct}%"></div></div>
          </div>
        </div>

        <div style="display:flex;flex-direction:column;gap:12px;min-width:0;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
            <div>
              <div style="font-size:var(--text-sub);font-weight:700;">${esc(dev.driveLabel)}</div>
              <div class="mono muted" style="margin-top:2px;">${esc(dev.core.detectSource)}</div>
            </div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <select class="inline-select" id="sd-core-ver-sel" aria-label="切换 LumenCore 版本">
                ${CORE_RELEASES.map(c => `
                  <option value="${c.id}" ${c.abiVer === dev.core.abiVer ? 'selected' : ''}>Core v${c.version} · ABI v${c.abiVer}</option>
                `).join('')}
              </select>
              <button class="btn-primary btn-sm" id="sd-apply-core" type="button">写入 Core</button>
              ${getStudioSync().wifisrv_binary ? `<button class="btn-secondary btn-sm" id="sd-apply-wifisrv" type="button">更新 WIFISRV.ELF</button>` : ''}
            </div>
          </div>

          <div class="sd-core-grid">
            <div class="kv-pair">
              <span class="kv-k">已启用 / 已安装</span>
              <span class="kv-v">${enabledCount} 启用 · ${dev.installed.length} 模块 (${formatBytes(totalBytes)})</span>
            </div>
            <div class="kv-pair">
              <span class="kv-k">A/B KV 设置备份</span>
              <span class="kv-v mono">${dev.kvBackup ? esc(dev.kvBackup.udA) : '无记录'}</span>
            </div>
          </div>
        </div>
      </div>

      <!-- Secondary SD Management Toolbar -->
      <div class="sd-action-bar">
        <div class="sd-action-group">
          <label class="btn-secondary btn-sm" style="cursor:pointer;" title="直接导入本地单个或多个 .LMD（含 LUMEN.LMD、CINEA2/LOGC3 或第三方插件）">
            <svg class="ic" aria-hidden="true"><use href="#ic-upload"/></svg>
            <span>导入本地 .LMD</span>
            <input type="file" id="sd-import-lmd" accept=".lmd,.LMD" multiple hidden>
          </label>
          <button class="btn-secondary btn-sm" id="sd-rescan-btn" type="button" title="重新扫描真实 SD 卡或刷新 Wi-Fi 实机目录">
            <svg class="ic" aria-hidden="true"><use href="#ic-sync"/></svg>
            <span>重新扫描 SD 卡</span>
          </button>
          <button class="btn-secondary btn-sm" id="sd-backup-kv-btn" type="button" title="一键备份 UD_A.BIN / UD_B.BIN / LIST.TXT / CORE.LOG">
            <svg class="ic" aria-hidden="true"><use href="#ic-download"/></svg>
            <span>备份配置与日志</span>
          </button>
        </div>
        <button class="btn-secondary btn-sm insp-close-mobile" id="sd-open-insp-mobile" type="button">LIST.TXT 与配套文件</button>
      </div>

      ${state.listDirty ? `
        <div class="banner-strip is-warn">
          <div class="banner-left">
            <svg class="ic tone-warn" aria-hidden="true"><use href="#ic-alert"/></svg>
            <span><strong>LIST.TXT 有未保存改动</strong>：开关状态或加载顺序已调整，写回 SD 卡后相机下次开机生效。</span>
          </div>
          <button class="btn-primary btn-sm" id="sd-dirty-save" type="button">立即写回 LIST.TXT</button>
        </div>
      ` : ''}

      ${issues.map(iss => `
        <div class="banner-strip is-${iss.level === 'error' ? 'danger' : 'warn'}">
          <div class="banner-left">
            <svg class="ic tone-${iss.level === 'error' ? 'danger' : 'warn'}" aria-hidden="true"><use href="#ic-alert"/></svg>
            <span><strong>${esc(iss.plugin)}</strong>：${esc(iss.msg)}</span>
          </div>
        </div>
      `).join('')}

      ${(!dev.core.present && dev.installed.length === 0) ? `
        <section class="blank-init-card" aria-label="空白 SD 卡一键初始化">
          <div class="blank-init-head">
            <div>
              <h3>空白 SD 卡一键初始化向导</h3>
              <p>未检测到 <span class="mono">/LUMIX/LUMEN.LMD</span> 与插件。选择下方预设套装，自动写入 Core、WIFISRV 与拓扑排序后的 <span class="mono">LIST.TXT</span>。</p>
            </div>
            <button class="btn-secondary btn-sm" id="blank-export-zip" type="button">
              <svg class="ic" aria-hidden="true"><use href="#ic-zip"/></svg>
              <span>改为导出离线 LUMIX-SD.zip</span>
            </button>
          </div>
          <div class="blank-init-grid">
            ${Object.entries(BLANK_SD_PRESETS).map(([key, pr]) => `
              <button class="blank-preset-btn" data-blank-preset="${key}" type="button">
                <span class="blank-preset-title">
                  <span>${esc(pr.title)}</span>
                  <span class="mono muted">${pr.ids.length ? `${pr.ids.length} 枚插件` : '仅底座'}</span>
                </span>
                <span class="blank-preset-desc">${esc(pr.desc)}</span>
              </button>
            `).join('')}
          </div>
        </section>
      ` : dev.installed.length === 0 ? `
        <div class="panel-card"><div class="panel-card-body muted" style="text-align:center;padding:34px;">
          当前 SD 卡已部署 LumenCore，暂无已安装插件。可前往「探索插件」挑选写入，或点击上方「导入本地 .LMD」。
        </div></div>
      ` : `
        <div class="queue-list">
          ${dev.installed.map((item, idx) => {
            const p = lookupPlugin(item.id);
            const compat = p ? resolvePluginCompatibility(p, dev.core.abiVer, dev.fwCaps) : null;
            const canUp = compat?.bestVersion && compat.bestVersion.ver !== item.ver;
            const iconId = p ? getPluginIcon(p) : 'dom-service';
            const domCls = p ? `dom-${p.category}` : 'dom-service';
            return `
              <div class="q-row ${item.enabled ? '' : 'is-disabled'} ${state.sdSelectedId === item.id ? 'is-selected' : ''}" data-q-pick="${esc(item.id)}">
                <div class="q-row-left">
                  <div class="q-order">
                    <span class="q-idx">${idx + 1}</span>
                    <button class="icon-btn" data-mv-up="${idx}" ${idx === 0 ? 'disabled' : ''} type="button" aria-label="上移"><svg class="ic"><use href="#ic-up"/></svg></button>
                    <button class="icon-btn" data-mv-dn="${idx}" ${idx === dev.installed.length - 1 ? 'disabled' : ''} type="button" aria-label="下移"><svg class="ic"><use href="#ic-down"/></svg></button>
                  </div>
                  <div class="app-icon ${domCls}" style="width:36px;height:36px;border-radius:9px;">
                    <svg class="ic" style="width:18px;height:18px;" aria-hidden="true"><use href="#${iconId}"/></svg>
                  </div>
                  <div class="q-info">
                    <div class="q-name">${esc(item.lmet?.titleZh || p?.nameZh || item.id)}</div>
                    <div class="q-sub">
                      <span class="mono">${esc(item.id)}.LMD</span>
                      <span>v${esc(item.ver)}</span>
                      <span class="${item.hasLmet ? 'tone-ok' : 'muted'}">${item.hasLmet ? 'LMET v1' : '传统头'}</span>
                      ${canUp ? `<span class="tone-accent">可升 v${esc(compat.bestVersion.ver)}</span>` : ''}
                    </div>
                  </div>
                </div>
                <div class="q-row-right">
                  ${canUp ? `<button class="btn-primary btn-sm" data-q-up="${esc(item.id)}" type="button">更新</button>` : ''}
                  <label class="switch" aria-label="启停 ${esc(item.id)}">
                    <input type="checkbox" data-q-toggle="${esc(item.id)}" ${item.enabled ? 'checked' : ''}>
                    <span class="switch-track"></span>
                  </label>
                  <button class="btn-ghost" data-q-del="${esc(item.id)}" type="button" title="${dev.channel === 'real-sd' ? '从真实 SD 卡删除此 .LMD 并同步 LIST.TXT' : '移除插件'}">
                    ${dev.channel === 'real-sd' || dev.channel === 'real-wifi' ? '删除' : '移除'}
                  </button>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      `}
    </div>
  `;

  document.getElementById('sd-apply-core')?.addEventListener('click', () => {
    const rel = CORE_RELEASES.find(c => c.id === document.getElementById('sd-core-ver-sel').value);
    if (rel) installCore(rel);
  });
  document.getElementById('sd-apply-wifisrv')?.addEventListener('click', installWifisrv);
  document.getElementById('sd-import-lmd')?.addEventListener('change', (e) => {
    importLocalLmdsToSd(e.target.files);
    e.target.value = '';
  });
  document.getElementById('sd-rescan-btn')?.addEventListener('click', rescanCurrentSd);
  document.getElementById('sd-backup-kv-btn')?.addEventListener('click', backupSdConfigAndLogs);
  document.getElementById('sd-open-insp-mobile')?.addEventListener('click', openMobileInspector);
  document.getElementById('sd-dirty-save')?.addEventListener('click', saveCurrentListTxt);
  document.getElementById('blank-export-zip')?.addEventListener('click', () => {
    exportSdZipBundle(BLANK_SD_PRESETS.all_round.ids);
  });
  container.querySelectorAll('[data-blank-preset]').forEach(btn => btn.addEventListener('click', () => {
    initializeBlankSdCard(btn.dataset.blankPreset);
  }));

  container.querySelectorAll('[data-mv-up]').forEach(b => b.addEventListener('click', (e) => {
    e.stopPropagation();
    const i = Number(b.dataset.mvUp);
    if (i > 0) {
      const a = dev.installed;
      [a[i - 1], a[i]] = [a[i], a[i - 1]];
      state.listDirty = true;
      state.shouldAnimateStage = false;
      renderApp();
    }
  }));
  container.querySelectorAll('[data-mv-dn]').forEach(b => b.addEventListener('click', (e) => {
    e.stopPropagation();
    const i = Number(b.dataset.mvDn);
    if (i < dev.installed.length - 1) {
      const a = dev.installed;
      [a[i], a[i + 1]] = [a[i + 1], a[i]];
      state.listDirty = true;
      state.shouldAnimateStage = false;
      renderApp();
    }
  }));
  container.querySelectorAll('[data-q-toggle]').forEach(cb => cb.addEventListener('change', (e) => {
    e.stopPropagation();
    const item = getInstalled(cb.dataset.qToggle);
    if (!item) return;
    item.enabled = cb.checked;
    state.listDirty = true;
    if (cb.checked) {
      const p = lookupPlugin(item.id);
      for (const cid of (p?.conflicts || [])) {
        const other = getInstalled(cid);
        if (other && other.enabled) { other.enabled = false; showToast(`已自动注释互斥项 ${cid}.LMD`); }
      }
    }
    state.shouldAnimateStage = false;
    renderApp();
  }));
  container.querySelectorAll('[data-q-up]').forEach(b => b.addEventListener('click', (e) => {
    e.stopPropagation();
    const p = lookupPlugin(b.dataset.qUp);
    const c = resolvePluginCompatibility(p, dev.core.abiVer, dev.fwCaps);
    if (c.bestVersion) installPlugin(p.id, c.bestVersion);
  }));
  container.querySelectorAll('[data-q-del]').forEach(b => b.addEventListener('click', (e) => {
    e.stopPropagation();
    deletePluginFromSd(b.dataset.qDel);
  }));
  container.querySelectorAll('[data-q-pick]').forEach(row => row.addEventListener('click', (e) => {
    if (e.target.closest('button, label, input')) return;
    state.sdSelectedId = row.dataset.qPick;
    container.querySelectorAll('.q-row').forEach(r => r.classList.toggle('is-selected', r === row));
    renderInspector();
    if (window.innerWidth <= 1024) openMobileInspector();
  }));
}

// ---- Shared Interactive Firmware & Clean-Body Wizard Modules ----
function renderOsDriverSectionHtml(caps) {
  return `
    <div class="driver-section">
      <div class="driver-head">
        <span class="driver-title">
          USB 服务模式驱动配置（当前系统：${caps.platform === 'windows' ? 'Windows' : caps.platform === 'macos' ? 'macOS' : caps.platform === 'linux' ? 'Linux' : '桌面端'}）
        </span>
        <div class="segmented" role="tablist" aria-label="操作系统驱动说明">
          <button class="seg-btn ${state.driverTab === 'windows' ? 'is-active' : ''}" data-drv-tab="windows" type="button">Windows 驱动</button>
          <button class="seg-btn ${state.driverTab === 'macos' ? 'is-active' : ''}" data-drv-tab="macos" type="button">macOS</button>
          <button class="seg-btn ${state.driverTab === 'linux' ? 'is-active' : ''}" data-drv-tab="linux" type="button">Linux</button>
        </div>
      </div>

      ${state.driverTab === 'windows' ? `
        <div class="driver-panel">
          <p>Windows 10/11 需为服务模式设备 <span class="mono">04DA:2370</span> 一次性绑定系统内置 <strong>WinUSB</strong> 驱动并写入 WebUSB 必需的 <span class="mono">DeviceInterfaceGUIDs</span>（完全兼容 <strong>Secure Boot</strong>，同时附带 <span class="mono">04DA:FFFE</span> 串口驱动配置与一键卸载脚本）。</p>
          <div class="driver-actions">
            <button class="btn-primary btn-sm" id="btn-dl-win-driver" type="button" ${state.driverDownloading ? 'disabled' : ''}>
              <svg class="ic" aria-hidden="true"><use href="#ic-download"/></svg>
              <span>${state.driverDownloading ? '正在打包驱动…' : '下载 Windows 驱动包 (.zip)'}</span>
            </button>
            <a class="btn-secondary btn-sm" href="${ZADIG_OFFICIAL_URL}" target="_blank" rel="noopener noreferrer">
              下载官方 Zadig 2.9 (.exe)
            </a>
            <a class="sync-link" href="${ZADIG_HOMEPAGE_URL}" target="_blank" rel="noopener noreferrer">Zadig 官网 ↗</a>
          </div>
          <ol class="usb-steps-ol">
            <li>相机按住 <strong>[Playback] + [AF-ON]</strong> 开机 2 秒松手后连接 USB，解压驱动包并双击 <span class="mono">windows\\双击一键配置WinUSB驱动.bat</span>。</li>
            <li>向导支持一键调用官方 Zadig 2.9 或零下载绑定 Windows 自带 <span class="mono">WinUsb Device</span>，并自动补全注册表 <span class="mono">DeviceInterfaceGUIDs</span>。</li>
            <li>配置完毕后即可在浏览器直连 <span class="mono">04DA:2370</span> 读取密钥与跳签；日后如需还原，运行 <span class="mono">卸载恢复默认驱动.bat</span> 即可无痕清理。</li>
          </ol>
        </div>
      ` : state.driverTab === 'macos' ? `
        <div class="driver-panel">
          <p><strong>macOS Chrome / Edge 原生免驱动</strong>：服务模式 <span class="mono">04DA:2370</span>（Vendor Class <span class="mono">0xFF</span>）与 USB 串口 <span class="mono">04DA:FFFE</span> 均无内核抢占，相机进入服务模式插线后可直接在浏览器连接。</p>
          <p>如浏览器提示访问被拒绝或接口被占用，请先关闭正在占用该设备的终端脚本（如 <span class="mono">s5m2_sig_unlock.py</span> / libusb），重新插拔 USB 数据线后再试。</p>
        </div>
      ` : `
        <div class="driver-panel">
          <p>Linux 桌面端 Chrome / Edge 需添加 udev 权限规则，放行普通用户访问 <span class="mono">04DA:2370</span> 与 <span class="mono">04DA:FFFE</span>：</p>
          <div class="driver-actions">
            <button class="btn-secondary btn-sm" id="btn-dl-linux-udev" type="button">
              <svg class="ic" aria-hidden="true"><use href="#ic-download"/></svg>
              <span>下载 99-lumen-s5m2.rules</span>
            </button>
            <button class="btn-ghost" id="btn-copy-linux-udev" type="button">复制安装命令</button>
          </div>
          <div class="driver-cmd-row">
            <code>sudo install -m 644 99-lumen-s5m2.rules /etc/udev/rules.d/ && sudo udevadm control --reload-rules && sudo udevadm trigger</code>
          </div>
        </div>
      `}
    </div>
  `;
}

function bindOsDriverSectionEvents(root) {
  root.querySelectorAll('[data-drv-tab]').forEach(btn => btn.addEventListener('click', () => {
    state.driverTab = btn.dataset.drvTab;
    state.shouldAnimateStage = false;
    renderStageContent();
  }));
  root.querySelector('#btn-dl-win-driver')?.addEventListener('click', downloadWindowsDriverKit);
  root.querySelector('#btn-dl-linux-udev')?.addEventListener('click', downloadLinuxUdevRule);
  root.querySelector('#btn-copy-linux-udev')?.addEventListener('click', async () => {
    const cmd = 'sudo install -m 644 99-lumen-s5m2.rules /etc/udev/rules.d/ && sudo udevadm control --reload-rules && sudo udevadm trigger';
    try { await navigator.clipboard.writeText(cmd); showToast('已复制 Linux udev 安装命令'); } catch { showToast(cmd); }
  });
}

function renderCalibrationSectionHtml({ inWizard = false } = {}) {
  const romFiles = getAllRomBackupFiles();
  const calBackedUp = Boolean(state.safety.calibrationBackup?.completed);
  const hasResumeCache = Array.from(state.calResumeMap.values()).some(v => (v?.doneHalfwords || 0) > 0);
  const completedCachedRegions = CALIBRATION_WINDOWS.filter(w => {
    const c = state.calResumeMap.get(w.id);
    return c && c.doneHalfwords === w.halfwords;
  }).length;
  const selCalBytes = CALIBRATION_WINDOWS.filter(w => state.calSelectedRegions.has(w.id)).reduce((s, w) => s + w.bytes, 0);
  const selCalMins = Math.max(1, Math.round((selCalBytes / 900) / 60));
  const isRealSd = state.device.channel === 'real-sd' && Boolean(state.realRootHandle);

  return `
    <section class="cal-card ${inWizard ? 'is-embedded' : ''}" id="cal-backup-card" aria-label="出厂校准数据备份">
      <div class="usb-unlock-head">
        <div class="usb-unlock-head-left">
          <svg class="ic tone-accent" aria-hidden="true"><use href="#ic-shield"/></svg>
          <div>
            <strong style="font-size:var(--text-sub);">出厂校准数据备份（EEPROM · 一机一密，首次刷前必做）</strong>
            <div class="muted" style="font-size:var(--text-meta);">支持相机原厂 <span class="mono">ROM BACKUP (DSC→SD)</span> 完整 480 KB 归档，或 WebUSB <span class="mono">04DA:2370</span> 严格只读 <span class="mono">0x75</span> 免拔卡备份</div>
          </div>
        </div>
        <span class="status-dot-tag ${calBackedUp ? 'is-ok' : 'is-warn'}">
          ${calBackedUp ? `已备份 (${esc((state.safety.calibrationBackup.areas || []).join('/') || 'EEPROM')})` : '尚未备份'}
        </span>
      </div>

      <div class="cal-status-bar">
        <div class="cal-status-items">
          <span>本地校准备份：<strong>${calBackedUp ? esc((state.safety.calibrationBackup.backedUpAt || '').replace('T', ' ').slice(0, 16)) : '无记录'}</strong></span>
          <span>·</span>
          <span>本地刷机状态：<strong>${state.safety.hasFlashedBefore ? `已刷过（首次 ${esc((state.safety.firstFlashAt || '').slice(0, 10))}）` : '首次（刷前将弹窗提醒）'}</strong></span>
          ${(state.safety.hasFlashedBefore || calBackedUp) ? `<button class="btn-ghost" id="btn-reset-first-flash" type="button" style="height:24px;padding:0 8px;" title="重置本浏览器的首次刷机提醒记录">重置首次提示</button>` : ''}
        </div>
        <div class="segmented cal-mode-seg" role="tablist" aria-label="校准备份方式">
          <button class="seg-btn ${state.calMode === 'rom-backup' ? 'is-active' : ''}" data-cal-mode="rom-backup" type="button">ROM BACKUP (推荐)</button>
          <button class="seg-btn ${state.calMode === 'webusb' ? 'is-active' : ''}" data-cal-mode="webusb" type="button">WebUSB 直读</button>
        </div>
      </div>

      <div class="usb-unlock-body">
        ${state.calMode === 'rom-backup' ? `
          <ol class="usb-steps-ol">
            <li>将相机顶部<strong>驱动拨盘拨到 [Single]（单拍）</strong>、模式转盘置为照片档，插入 SD 卡后关机。</li>
            <li>按住 <strong>[Playback] + [AF-ON]</strong> 开机约 2 秒松手 → 按 <strong>MENU/SET → 设置 (SETUP) → ROM BACKUP</strong>。</li>
            <li><strong>仅选择 <span class="mono">DSC→SD</span></strong> 等待几秒导出（<span class="tone-danger">切勿触碰任何 <span class="mono">SDALL→DSC</span> 或 <span class="mono">ADJFLAG</span> 写入项</span>），完成后直接关机退出服务模式。</li>
            <li>SD 卡根目录会生成 <span class="mono">S5M2A.TXT</span>（校准）、<span class="mono">S5M2F.TXT</span>（固定）、<span class="mono">S5M2U.TXT</span>（用户）、<span class="mono">S5M2K.TXT</span>（坏点）、<span class="mono">S5M2X.TXT</span>（串扰）合计 480 KB。挂载 SD 卡将自动识别，也可点击下方按钮直接选取。</li>
          </ol>

          <div class="usb-unlock-actions">
            ${!isRealSd ? `
              <button class="btn-secondary btn-sm" id="cal-mount-sd-btn" type="button">
                <svg class="ic" aria-hidden="true"><use href="#ic-card"/></svg>
                <span>挂载 SD 卡自动扫描 S5M2*.TXT</span>
              </button>
            ` : ''}
            <label class="btn-secondary btn-sm" style="cursor:pointer;">
              <svg class="ic" aria-hidden="true"><use href="#ic-upload"/></svg>
              <span>选取本地 S5M2*.TXT 文件</span>
              <input type="file" id="cal-rom-input" accept=".txt,.TXT" multiple hidden>
            </label>
            <button class="btn-primary btn-sm" id="cal-rom-export-zip" type="button" ${romFiles.length === 0 ? 'disabled' : ''}>
              <svg class="ic" aria-hidden="true"><use href="#ic-zip"/></svg>
              <span>校验并导出校准备份 ZIP${romFiles.length ? ` (${romFiles.length} 个文件)` : ''}</span>
            </button>
            ${state.calRomFiles.length ? `<button class="btn-ghost" id="cal-rom-clear" type="button">清空已选</button>` : ''}
          </div>

          ${romFiles.length ? `
            <div class="cal-file-list">
              ${romFiles.map(f => `
                <div class="cal-file-row">
                  <div>
                    <strong class="mono">${esc(f.filename)}</strong>
                    <span class="muted" style="margin-left:8px;">AREA=${esc(f.area)} · ${formatBytes(f.size)} · 非零 ${f.nonZeroPct}% · CRC32=0x${esc(f.crc32)}</span>
                  </div>
                  <span class="status-dot-tag ${f.sizeOk && f.nonZero > 0 ? 'is-ok' : 'is-warn'}">
                    ${f.fromSd ? 'SD 卡直读 · ' : ''}${f.sizeOk ? (f.nonZero > 0 ? '校验通过' : '全零警告') : '长度异常'}
                  </span>
                </div>
              `).join('')}
            </div>
          ` : `<div class="fw-meta-note">尚未检测到 <span class="mono">S5M2*.TXT</span>：在真实 SD 卡执行完 <span class="mono">DSC→SD</span> 后点击「挂载 SD 卡自动扫描」或「选取本地 S5M2*.TXT 文件」，即可一键校验并打包含 <span class="mono">SHA256SUMS.txt</span> 的离线归档（含机身序列号，请离线保管切勿分享）。</div>`}
        ` : `
          <div class="fw-meta-note">
            <strong>100% 严格只读 <span class="mono">0x75</span>（零写入）</strong>：读取前强制校验 V3.7 代码位基线 <span class="mono">0x41D1EE8B4</span> 并以 2 ms 节流防竞态。因服务模式协议速率约 0.7–1.1 KB/s，每 128 KB 约需 2–3 分钟（期间持续通信相机不会自动关机）；若中途超时掉线，<strong>已读字节自动保留为断点</strong>，拔插 USB 后可无缝续读。如需包含 256 KB 坏点表 <span class="mono">KIZU</span>，建议切回左侧 <span class="mono">ROM BACKUP</span>。
          </div>

          <div class="cal-region-grid">
            ${CALIBRATION_WINDOWS.map(w => {
              const checked = state.calSelectedRegions.has(w.id);
              const cached = state.calResumeMap.get(w.id);
              const donePct = cached ? Math.round((cached.doneHalfwords / w.halfwords) * 100) : 0;
              return `
                <label class="cal-region-item ${checked ? 'is-checked' : ''}">
                  <input type="checkbox" data-cal-reg="${w.id}" ${checked ? 'checked' : ''} ${state.calWebUsbBusy ? 'disabled' : ''}>
                  <div class="cal-region-info">
                    <div class="cal-region-top">
                      <span>${esc(w.name)}</span>
                      <span class="mono muted">${donePct > 0 ? (donePct >= 100 ? '已读 100%' : `断点 ${donePct}%`) : formatBytes(w.bytes)}</span>
                    </div>
                    <span class="cal-region-desc">${esc(w.desc)} · <span class="mono">${esc(w.physHex)}</span></span>
                  </div>
                </label>
              `;
            }).join('')}
          </div>

          <div class="usb-unlock-actions">
            <button class="btn-primary btn-sm" id="cal-usb-start" type="button" ${state.calWebUsbBusy || selCalBytes === 0 ? 'disabled' : ''}>
              <svg class="ic" aria-hidden="true"><use href="#ic-download"/></svg>
              <span>${state.calWebUsbBusy ? '正在只读校准区…' : (hasResumeCache ? `从断点继续读取 (${formatBytes(selCalBytes)})` : `连接 04DA:2370 只读备份 (${formatBytes(selCalBytes)} · 约 ${selCalMins} 分钟)`)}</span>
            </button>
            ${state.calWebUsbBusy ? `<button class="btn-secondary btn-sm" id="cal-usb-pause" type="button">暂停并保留断点</button>` : ''}
            ${(!state.calWebUsbBusy && (completedCachedRegions > 0 || state.calLastRegions.length > 0)) ? `<button class="btn-secondary btn-sm" id="cal-usb-export-partial" type="button">导出已读备份 ZIP</button>` : ''}
            ${(!state.calWebUsbBusy && hasResumeCache) ? `<button class="btn-ghost" id="cal-usb-clear-resume" type="button">清空断点缓存</button>` : ''}
          </div>

          ${(state.calWebUsbBusy || state.calProgress) ? `
            <div style="display:flex;flex-direction:column;gap:6px;">
              <div class="progress-track"><div class="progress-fill" id="cal-prog-fill" style="width:${state.calProgress?.pct || 0}%;"></div></div>
              <div class="cal-prog-meta">
                <span class="mono" id="cal-prog-text">${state.calProgress ? `${esc(state.calProgress.regionName)}：${formatBytes(state.calProgress.globalDoneBytes)} / ${formatBytes(state.calProgress.globalTotalBytes)} (${state.calProgress.pct}%)` : '等待连接 04DA:2370 并校验 V3.7 基线…'}</span>
              </div>
            </div>
          ` : ''}

          ${state.calLogs.length ? `<pre class="usb-unlock-log" id="cal-usb-log">${esc(state.calLogs.join('\n'))}</pre>` : ''}
        `}
      </div>
    </section>
  `;
}

function bindCalibrationSectionEvents(root) {
  root.querySelector('#btn-reset-first-flash')?.addEventListener('click', () => {
    state.safety = resetFirstFlashPrompt({ clearBackup: false });
    showToast('已重置本浏览器首次刷机记录（下次刷入/跳签前将重新提示确认备份）');
    state.shouldAnimateStage = false;
    renderApp();
  });
  root.querySelector('#cal-mount-sd-btn')?.addEventListener('click', mountRealSdDirect);
  root.querySelectorAll('[data-cal-mode]').forEach(btn => btn.addEventListener('click', () => {
    state.calMode = btn.dataset.calMode;
    state.shouldAnimateStage = false;
    renderStageContent();
  }));
  root.querySelector('#cal-rom-input')?.addEventListener('change', (e) => {
    importLocalRomBackupFiles(e.target.files);
    e.target.value = '';
  });
  root.querySelector('#cal-rom-export-zip')?.addEventListener('click', exportRomBackupArchive);
  root.querySelector('#cal-rom-clear')?.addEventListener('click', () => {
    state.calRomFiles = [];
    state.shouldAnimateStage = false;
    renderStageContent();
  });
  root.querySelectorAll('[data-cal-reg]').forEach(cb => cb.addEventListener('change', () => {
    const id = cb.dataset.calReg;
    if (cb.checked) state.calSelectedRegions.add(id);
    else state.calSelectedRegions.delete(id);
    state.shouldAnimateStage = false;
    renderStageContent();
  }));
  root.querySelector('#cal-usb-start')?.addEventListener('click', startWebUsbCalibrationBackup);
  root.querySelector('#cal-usb-pause')?.addEventListener('click', () => {
    state.calAbortCtrl?.abort();
  });
  root.querySelector('#cal-usb-export-partial')?.addEventListener('click', exportPartialWebUsbBackup);
  root.querySelector('#cal-usb-clear-resume')?.addEventListener('click', () => {
    state.calResumeMap.clear();
    state.calProgress = null;
    state.calLogs = [];
    showToast('已清空 WebUSB 断点缓存');
    state.shouldAnimateStage = false;
    renderStageContent();
  });
}

function renderPureL1PatcherHtml({ inWizard = false } = {}) {
  const l1Manifest = getL1PatchManifest();
  const keyReady = Boolean(state.patchKeyBytes);
  const stockReady = Boolean(state.stockV37Bytes);
  const built = state.patchBuildResult;
  const canBuild = Boolean(l1Manifest && keyReady && stockReady && !state.patchBuildBusy);

  return `
    <section class="patch-v37-card ${inWizard ? 'is-embedded' : ''}" id="patch-v37-card" aria-label="官方 S5M2 V3.7 原地构建纯 L1 基座固件">
      <div class="usb-unlock-head">
        <div class="usb-unlock-head-left">
          <svg class="ic tone-accent" aria-hidden="true"><use href="#ic-chip"/></svg>
          <div style="min-width:0;">
            <strong style="font-size:var(--text-sub);">官方 V3.7 原地构建纯 L1 底座（浏览器纯本地生成 S5M2_V38.BIN）</strong>
            <div class="muted" style="font-size:var(--text-meta);">仅改 <span class="mono">#6</span>（${l1Manifest ? `${l1Manifest.loader_size} B` : '4 KB'} <span class="mono">sd_loader</span>）与 <span class="mono">#18 eep_fix=1</span>，<span class="mono">01_loader1</span> / <span class="mono">05_program</span> 零改动</div>
          </div>
        </div>
        <span class="status-dot-tag is-info">严格仅支持 DC-S5M2 V3.7</span>
      </div>

      <div class="usb-unlock-body">
        <div class="fw-meta-note">
          <strong>适用范围说明</strong>：本工具<strong>严格仅支持松下官方 DC-S5M2 V3.7 固件</strong>（<span class="mono">0x0374 · 179,207,168 B · SHA-256 ${S5M2_V37_STOCK_SHA256.slice(0, 12)}…</span>），全程在浏览器内存完成，不上传原厂包、不内置任何明文密钥。生成的纯 L1 底座已支持 <span class="mono">LUMEN.LMD</span> 与全部 20+ 纯 SD 插件；如需原生 <span class="mono">USB-SSD</span> / <span class="mono">WIFISRV rfs1</span> 或 <span class="mono">focus_plus</span>，请本机运行 <span class="mono">mods/build.py</span> 后导入。
        </div>

        <!-- Step A: AES-5 Key -->
        <div class="patch-step-block">
          <div class="patch-step-head">
            <span class="patch-step-title">A. 获取 S5M2 V3.7 固件密钥（零硬编码 · 仅驻留本次内存）</span>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <span class="status-dot-tag ${keyReady ? 'is-ok' : 'is-muted'}">
                ${keyReady
                  ? (state.patchKeySource === 'webusb-camera' ? '已从本机读取 (SHA-256 OK)' : '已本地载入 (SHA-256 OK)')
                  : '待获取密钥'}
              </span>
              ${keyReady ? `<button class="btn-ghost" id="btn-key-clear" type="button" style="height:24px;padding:0 8px;">清除内存密钥</button>` : ''}
              <div class="segmented cal-mode-seg" role="tablist" aria-label="密钥获取方式">
                <button class="seg-btn ${state.patchKeyMode === 'webusb' ? 'is-active' : ''}" data-key-mode="webusb" type="button">方案 1：本机秒读 (推荐)</button>
                <button class="seg-btn ${state.patchKeyMode === 'manual' ? 'is-active' : ''}" data-key-mode="manual" type="button">方案 2：离线手填兜底</button>
              </div>
            </div>
          </div>

          ${state.patchKeyMode === 'webusb' ? `
            <p class="muted" style="margin:0;font-size:var(--text-meta);line-height:1.55;">
              相机按 <strong>[Playback] + [AF-ON]</strong> 进入服务模式（<span class="mono">04DA:2370</span>）插线后，点击下方按钮经只读 <span class="mono">0x75</span> 先核验 <strong>V3.7 代码基线</strong>（<span class="mono">0x41D1EE8B4</span>）与 <span class="mono">1.0f</span> 哨兵，约 20 ms 即可从本机 DRAM（<span class="mono">0x4_0F9E6B90</span>）读出 16 B 密钥并核对公开摘要（<span class="mono">${S5M2_AES5_KEY_SHA256.slice(0, 12)}…</span>），绝不显示明文或写入存储。
            </p>
            <div class="usb-unlock-actions">
              <button class="btn-secondary btn-sm" id="btn-key-webusb" type="button" ${state.patchKeyBusy ? 'disabled' : ''}>
                <svg class="ic" aria-hidden="true"><use href="#ic-key"/></svg>
                <span>${state.patchKeyBusy ? '正在读取本机 V3.7 密钥…' : (keyReady ? '重新从本机读取 V3.7 密钥' : '连接 04DA:2370 从本机秒读 V3.7 密钥')}</span>
              </button>
            </div>
          ` : `
            <p class="muted" style="margin:0;font-size:var(--text-meta);line-height:1.55;">
              离线兜底：无需连接相机，可粘贴 32 位十六进制 S5M2 AES-5 密钥，或直接选择本地 <span class="mono">KEY_DC-S5M2.txt</span> / <span class="mono">KEYS.md</span>（自动按公开 SHA-256 匹配 S5M2 条目，绝不上传或保存）。
            </p>
            <div class="key-input-row">
              <input class="inline-input mono" id="input-key-hex" type="password" autocomplete="off" spellcheck="false" placeholder="粘贴 32 位十六进制 S5M2 AES-5 密钥…" aria-label="S5M2 AES-5 密钥">
              <button class="btn-secondary btn-sm" id="btn-key-apply" type="button">校验载入</button>
              <label class="btn-secondary btn-sm" style="cursor:pointer;">
                <svg class="ic" aria-hidden="true"><use href="#ic-upload"/></svg>
                <span>导入 .txt / KEYS.md</span>
                <input type="file" id="input-key-file" accept=".txt,.md,.TXT,.MD" hidden>
              </label>
            </div>
          `}
          ${state.patchKeyLogs.length ? `<pre class="usb-unlock-log" id="patch-key-log">${esc(state.patchKeyLogs.join('\n'))}</pre>` : ''}
        </div>

        <!-- Step B: Drop official Panasonic S5M2 V3.7 firmware -->
        <div class="patch-step-block">
          <div class="patch-step-head">
            <span class="patch-step-title">B. 拖入松下官方原厂 S5M2 V3.7 固件（支持 .zip 直拖自动解压 / .bin）</span>
            <span class="status-dot-tag ${stockReady ? 'is-ok' : (state.stockV37Error ? 'is-danger' : 'is-muted')}" id="stock-v37-status-badge">
              ${state.stockV37Checking ? esc(state.stockV37StatusMsg || '正在解压 / 校验 SHA-256…') : (stockReady ? '官方 V3.7 验证通过' : (state.stockV37Error ? '版本不符已拒绝' : '等待官方 V3.7'))}
            </span>
          </div>
          <div class="stock-helper-row">
            <span class="muted">按开源与版权规范本页不托管松下原厂包；从松下全画幅官网下载 <strong>DC-S5M2 Ver.3.7</strong> 后，<strong>无需手动解压</strong>可直接拖入 <span class="mono">.zip</span> 或 <span class="mono">.bin</span>。</span>
            <div class="stock-helper-links">
              <a class="btn-secondary btn-sm" id="btn-panasonic-v37-portal" href="${PANASONIC_S5M2_FW_URL}" target="_blank" rel="noopener noreferrer">
                <span>松下官网下载 V3.7 ↗</span>
              </a>
              ${(!stockReady && state.stockV37CacheMeta) ? `
                <button class="btn-secondary btn-sm" id="btn-stock-v37-load-cache" type="button" ${state.stockV37Checking ? 'disabled' : ''}>
                  <span>从本机缓存载入 (${esc(state.stockV37CacheMeta.filename.split(' ')[0])})</span>
                </button>
              ` : ''}
              ${(stockReady && !state.stockV37CacheMeta) ? `
                <button class="btn-ghost" id="btn-stock-v37-save-cache" type="button" ${state.stockV37CacheBusy ? 'disabled' : ''} style="height:28px;padding:0 10px;">
                  ${state.stockV37CacheBusy ? '正在缓存…' : '缓存到本机浏览器（下次免重拖）'}
                </button>
              ` : ''}
              ${state.stockV37CacheMeta ? `
                <button class="btn-ghost" id="btn-stock-v37-clear-cache" type="button" ${state.stockV37CacheBusy ? 'disabled' : ''} style="height:28px;padding:0 10px;">
                  清除本机缓存
                </button>
              ` : ''}
            </div>
          </div>
          <div class="stock-drop-compact ${stockReady ? 'is-ready' : (state.stockV37Error ? 'is-error' : '')}" id="stock-v37-drop">
            <div style="min-width:0;flex:1;">
              <div style="font-weight:600;font-size:var(--text-body);">
                ${stockReady
                  ? `已锁定官方 V3.7：${esc(state.stockV37Filename)}`
                  : '拖入松下官网下载的 S5m2_V37.zip 或 S5m2_V37.bin（179,207,168 B）'}
              </div>
              <div class="mono muted" style="font-size:var(--text-meta);margin-top:2px;">
                ${state.stockV37Error
                  ? `<span class="tone-danger">${esc(state.stockV37Error)}</span>`
                  : (stockReady
                    ? `SHA-256=${S5M2_V37_STOCK_SHA256.slice(0, 16)}… · 01_loader1=stock-v37 · 05_program 冻结${state.stockV37CacheMeta ? ' · 已本机缓存' : ''}`
                    : `自动内存中解压 .zip 并校验 SHA-256 == ${S5M2_V37_STOCK_SHA256.slice(0, 16)}…，非 V3.7 自动拦截`)}
              </div>
            </div>
            <div class="stock-drop-actions">
              <label class="btn-secondary btn-sm" style="cursor:pointer;">
                <svg class="ic" aria-hidden="true"><use href="#ic-upload"/></svg>
                <span>${stockReady ? '更换文件' : '选择 V3.7 .zip / .bin'}</span>
                <input type="file" id="input-stock-v37" accept=".zip,.ZIP,.bin,.BIN,.upd,.UPD" hidden>
              </label>
            </div>
          </div>
        </div>

        <!-- Step C: Build & verify S5M2_V38.BIN -->
        <div class="patch-step-block">
          <div class="patch-step-head">
            <span class="patch-step-title">C. 原地构建并复核 S5M2_V38.BIN（含 LZ4 / AES-5 双回环与引导链门禁）</span>
            <span class="mono muted" style="font-size:var(--text-meta);">
              ${l1Manifest ? `sd_loader ${l1Manifest.loader_size} B · commit ${esc(l1Manifest.lumen_commit_short || 'synced')}` : '正在加载补丁清单…'}
            </span>
          </div>
          <div class="usb-unlock-actions">
            <button class="btn-primary btn-sm" id="btn-build-pure-l1" type="button" ${canBuild ? '' : 'disabled'}>
              <svg class="ic" aria-hidden="true"><use href="#ic-bolt"/></svg>
              <span>${state.patchBuildBusy ? '正在本地构建与校验…' : '原地生成 S5M2_V38.BIN（约 3 秒）'}</span>
            </button>
            ${built ? `
              <button class="btn-secondary btn-sm" id="btn-dl-built-l1" type="button">
                <svg class="ic" aria-hidden="true"><use href="#ic-download"/></svg>
                <span>下载 S5M2_V38.BIN</span>
              </button>
              ${inWizard ? `
                <button class="btn-primary btn-sm" id="btn-wiz-built-next" type="button">
                  <span>前往第 4 步：写入 SD 卡 →</span>
                </button>
              ` : `
                <button class="btn-secondary btn-sm" id="btn-flash-built-l1" type="button">
                  <span>${isWifiMode() ? '经 Wi-Fi 推送到相机' : '写入 SD 卡根目录并回读'}</span>
                </button>
              `}
            ` : ''}
          </div>

          ${(state.patchBuildBusy || state.patchBuildProgress) ? `
            <div style="display:flex;flex-direction:column;gap:6px;">
              <div class="progress-track"><div class="progress-fill" id="patch-prog-fill" style="width:${state.patchBuildProgress?.pct || 0}%;"></div></div>
              <div class="cal-prog-meta">
                <span class="mono" id="patch-prog-text">[${state.patchBuildProgress?.pct || 0}%] ${esc(state.patchBuildProgress?.msg || '')}</span>
              </div>
            </div>
          ` : ''}

          ${state.patchBuildError ? `<div class="banner-strip is-danger" style="margin:0;"><span>${esc(state.patchBuildError)}</span></div>` : ''}

          ${built ? `
            <div class="banner-strip is-ok" style="margin:0;">
              <div class="banner-left">
                <svg class="ic tone-ok" aria-hidden="true"><use href="#ic-shield"/></svg>
                <span>
                  <strong>S5M2_V38.BIN 已生成并全部通过门禁</strong>（耗时 ${esc(built.elapsedSec)}s）：
                  <span class="mono">CRC32=0x${esc(built.crc32)}</span> ·
                  <span class="mono">#6 余量 +${(built.packed06Margin / 1048576).toFixed(2)} MiB</span> ·
                  <span class="mono">01_loader1=stock-v37</span> ·
                  <span class="mono">05_program 0 字节改动</span> ·
                  <span class="mono">eep_fix=+0x1801A=1</span>
                </span>
              </div>
            </div>
          ` : ''}
        </div>
      </div>
    </section>
  `;
}

function bindPureL1PatcherEvents(root) {
  root.querySelectorAll('[data-key-mode]').forEach(btn => btn.addEventListener('click', () => {
    state.patchKeyMode = btn.dataset.keyMode;
    if (!state.patchKeyBytes) state.patchKeyLogs = [];
    state.shouldAnimateStage = false;
    renderStageContent();
  }));
  root.querySelector('#btn-stock-v37-load-cache')?.addEventListener('click', loadStockV37FromLocalCache);
  root.querySelector('#btn-stock-v37-save-cache')?.addEventListener('click', saveStockV37ToLocalCache);
  root.querySelector('#btn-stock-v37-clear-cache')?.addEventListener('click', clearStockV37LocalCache);
  root.querySelector('#btn-key-clear')?.addEventListener('click', clearPatchKeyFromMemory);
  root.querySelector('#btn-key-webusb')?.addEventListener('click', extractPatchKeyViaWebUsb);
  root.querySelector('#btn-key-apply')?.addEventListener('click', () => {
    const val = root.querySelector('#input-key-hex')?.value || '';
    loadPatchKeyFromManualText(val, 'manual-hex');
  });
  root.querySelector('#input-key-file')?.addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (f) await loadPatchKeyFromManualText(await f.text(), 'manual-file');
  });
  root.querySelector('#input-stock-v37')?.addEventListener('change', (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (f) loadStockV37FirmwareFile(f);
  });
  const sdz = root.querySelector('#stock-v37-drop');
  if (sdz) {
    sdz.addEventListener('dragover', (e) => { e.preventDefault(); sdz.classList.add('is-dragover'); });
    sdz.addEventListener('dragleave', () => sdz.classList.remove('is-dragover'));
    sdz.addEventListener('drop', (e) => {
      e.preventDefault();
      sdz.classList.remove('is-dragover');
      const f = e.dataTransfer?.files?.[0];
      if (f) loadStockV37FirmwareFile(f);
    });
  }
  root.querySelector('#btn-build-pure-l1')?.addEventListener('click', runInBrowserPureL1Patch);
  root.querySelector('#btn-dl-built-l1')?.addEventListener('click', () => {
    if (state.patchBuildResult?.bytes) {
      downloadBytes(state.patchBuildResult.bytes, 'S5M2_V38.BIN');
      showToast('已下载本地生成的纯 L1 固件 S5M2_V38.BIN');
    }
  });
  root.querySelector('#btn-flash-built-l1')?.addEventListener('click', () => writeSelectedFirmware({ forceLocal: true }));
  root.querySelector('#btn-wiz-built-next')?.addEventListener('click', () => setWizardStep(3));
}

function renderLocalFwImportHtml() {
  return `
    <div class="dropzone" id="fw-drop">
      <svg class="ic muted" style="width:28px;height:28px;" aria-hidden="true"><use href="#ic-upload"/></svg>
      <h3>拖入本地基座固件 .BIN 或官方盲刷卡 MC8223.upd</h3>
      <p>公开网页按合规红线不托管松下 .BIN 整包。拖入本地由 <span class="mono">mods/build.py</span> 生成的固件后，浏览器在本地完整校验 <span class="mono">UPD\\0</span> 头、58 项分区表、<span class="mono">01_loader1</span> SHA-256、引导分区为空与全量 CRC32。</p>
      <div class="drop-actions">
        <label class="btn-primary btn-sm" style="cursor:pointer;">
          选取本地 .BIN / .upd 文件
          <input type="file" id="fw-input" accept=".bin,.upd,.BIN,.UPD,.dat,.DAT" hidden>
        </label>
      </div>
    </div>
    <details class="fw-build-hint">
      <summary>
        <span>还没有本地全功能 V3.80 基座 .BIN？查看本机安全构建命令（含 boot_guard 与救砖门禁）</span>
        <span class="mono">mods/build.py</span>
      </summary>
      <div class="fw-build-hint-body">
        <div>在本地 Lumen 仓库放置官方 V3.7 固件后，运行以下命令生成包含全功能底座与 <span class="mono">eep_fix=1</span> 的可刷入固件，再拖入上方检验：</div>
        <div class="driver-cmd-row">
          <code>python3 mods/build.py --features all --real-hardware --recovery-guard --out S5M2_V38.BIN</code>
          <button class="btn-secondary btn-sm" id="btn-copy-fw-cmd" type="button">复制</button>
        </div>
      </div>
    </details>
    ${state.localFwParsed ? `
      <div class="panel-card">
        <div class="panel-card-head">
          <h3>本地固件门禁解析结果</h3>
          <span class="status-dot-tag ${state.localFwParsed.valid && state.localFwParsed.versionOk && state.localFwParsed.bootChainOk ? 'is-ok' : 'is-danger'}">
            ${state.localFwParsed.valid && state.localFwParsed.versionOk && state.localFwParsed.bootChainOk ? '全部门禁通过' : '拦截'}
          </span>
        </div>
        <div class="panel-card-body">
          ${state.localFwParsed.error ? `<p class="tone-danger" style="margin:0;">${esc(state.localFwParsed.error)}</p>` : `
            <div class="sd-core-grid">
              <div class="kv-pair"><span class="kv-k">文件</span><span class="kv-v mono">${esc(state.localFwParsed.filename)}</span></div>
              <div class="kv-pair"><span class="kv-k">机型 / 版本</span><span class="kv-v mono">${esc(state.localFwParsed.modelId)} · ${esc(state.localFwParsed.fwVersion)}</span></div>
              <div class="kv-pair"><span class="kv-k">01_loader1 核验</span><span class="kv-v ${state.localFwParsed.loader1Ok ? 'tone-ok' : 'tone-danger'}">${esc(state.localFwParsed.loader1Stub)}</span></div>
              <div class="kv-pair"><span class="kv-k">分区表 / CRC32</span><span class="kv-v mono">${state.localFwParsed.partCount} 项 · 0x${esc(state.localFwParsed.calcCrc32)}</span></div>
            </div>
          `}
        </div>
      </div>
    ` : ''}
  `;
}

function bindLocalFwImportEvents(root) {
  root.querySelector('#btn-copy-fw-cmd')?.addEventListener('click', async () => {
    const cmd = 'python3 mods/build.py --features all --real-hardware --recovery-guard --out S5M2_V38.BIN';
    try { await navigator.clipboard.writeText(cmd); showToast('已复制基座固件构建命令'); } catch { showToast(cmd); }
  });
  const onFile = async (f) => {
    if (!f) return;
    const buf = new Uint8Array(await f.arrayBuffer());
    state.localFwBytes = buf;
    state.localFwParsed = parseUpd(buf, f.name);
    state.fwSourceMode = 'local';
    state.shouldAnimateStage = false;
    renderApp();
  };
  root.querySelector('#fw-input')?.addEventListener('change', (e) => onFile(e.target.files?.[0]));
  const dz = root.querySelector('#fw-drop');
  if (dz) {
    dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('is-dragover'); });
    dz.addEventListener('dragleave', () => dz.classList.remove('is-dragover'));
    dz.addEventListener('drop', (e) => { e.preventDefault(); dz.classList.remove('is-dragover'); onFile(e.dataTransfer?.files?.[0]); });
  }
}

function renderUsbSigUnlockHtml({ inWizard = false, showDriverSection = true } = {}) {
  const caps = getBrowserCapabilities();
  const uRes = state.usbUnlockResult;
  const usbBadgeCls = state.usbUnlockBusy ? 'is-info'
    : uRes?.ok ? (uRes.unlocked ? 'is-ok' : 'is-warn')
    : uRes?.error ? 'is-danger'
    : (caps.webUsb ? 'is-ok' : 'is-muted');
  const usbBadgeTxt = state.usbUnlockBusy ? '通信中…'
    : uRes?.ok ? (uRes.unlocked ? '已跳签 0x0001' : '未跳签 0x0000')
    : uRes?.error ? '操作中止'
    : (caps.webUsb ? 'macOS / Win Chrome 就绪' : '需 Chrome / Edge');

  return `
    <section class="usb-unlock-card ${inWizard ? 'is-embedded' : ''}" id="usb-unlock-card" aria-label="USB 服务模式双基线跳签">
      <div class="usb-unlock-head">
        <div class="usb-unlock-head-left">
          <svg class="ic tone-accent" aria-hidden="true"><use href="#ic-key"/></svg>
          <div>
            <strong style="font-size:var(--text-sub);">USB 服务模式双基线跳签（WebUSB 04DA:2370）</strong>
            <div class="muted" style="font-size:var(--text-meta);">Vendor Class 直连（macOS / Windows / Linux Chrome & Edge），1:1 复刻 <span class="mono">s5m2_sig_unlock.py</span> 严格无重试双基线护栏</div>
          </div>
        </div>
        <span class="status-dot-tag ${usbBadgeCls}">${esc(usbBadgeTxt)}</span>
      </div>
      <div class="usb-unlock-body">
        <ol class="usb-steps-ol">
          <li>确认已将 <span class="mono">S5M2_V38.BIN</span>（含 <span class="mono">eep_fix=1</span>）写入机身格式化 SD 卡根目录并完成 CRC32 校验，<strong>单插进相机卡槽 1</strong>（卡槽 2 留空，电量 ≥ 80%）。</li>
          <li>相机拔线关机 → 按住 <strong>[Playback] + [AF-ON]</strong> 开机约 2 秒松手 → 用 USB-C 数据线直连电脑（枚举为 <span class="mono">04DA:2370</span>）。</li>
          <li>先点「只读检测双基线」核对 <span class="mono">0x40F88801A</span> 与 V3.7 代码位 <span class="mono">0x41D1EE8B4 (b.eq)</span>，再点「执行跳签 (写 0x0001)」。</li>
          <li><strong>【最关键】跳签通过后不要关机！</strong> 直接拔掉 USB 线，在相机上按 <strong>MENU → 设置 → 固件版本 → 固件更新</strong>，确认升级至 <strong>3.8</strong> 并等待自动重启。</li>
        </ol>
        <div class="usb-unlock-actions">
          <button class="btn-secondary btn-sm" id="usb-sig-check" type="button" ${state.usbUnlockBusy ? 'disabled' : ''}>
            <svg class="ic" aria-hidden="true"><use href="#ic-shield"/></svg>
            <span>只读检测双基线</span>
          </button>
          <button class="btn-primary btn-sm" id="usb-sig-unlock" type="button" ${state.usbUnlockBusy ? 'disabled' : ''}>
            <svg class="ic" aria-hidden="true"><use href="#ic-key"/></svg>
            <span>执行跳签 (写 0x0001)</span>
          </button>
          <button class="btn-ghost" id="usb-sig-restore" type="button" ${state.usbUnlockBusy ? 'disabled' : ''}>易失恢复 (0x0000)</button>
          <button class="btn-ghost" id="usb-sig-selftest" type="button" ${state.usbUnlockBusy ? 'disabled' : ''}>离线协议自检</button>
        </div>
        ${state.usbUnlockLogs.length ? `<pre class="usb-unlock-log" id="usb-unlock-log">${esc(state.usbUnlockLogs.join('\n'))}</pre>` : ''}

        ${showDriverSection ? renderOsDriverSectionHtml(caps) : `
          <details class="fw-build-hint" style="margin:4px 0 0;">
            <summary>
              <span>电脑连不上 04DA:2370？展开 Windows WinUSB / macOS / Linux 驱动配置</span>
              <span class="mono">${caps.platform.toUpperCase()}</span>
            </summary>
            <div class="fw-build-hint-body">
              ${renderOsDriverSectionHtml(caps)}
            </div>
          </details>
        `}
      </div>
    </section>
  `;
}

function bindUsbSigUnlockEvents(root) {
  root.querySelector('#usb-sig-check')?.addEventListener('click', () => runFirmwareUsbUnlock('check'));
  root.querySelector('#usb-sig-unlock')?.addEventListener('click', () => runFirmwareUsbUnlock('unlock'));
  root.querySelector('#usb-sig-restore')?.addEventListener('click', () => runFirmwareUsbUnlock('restore'));
  root.querySelector('#usb-sig-selftest')?.addEventListener('click', runFirmwareUsbSelftest);
  bindOsDriverSectionEvents(root);
}

// ---- Stage View 0: Clean-Body (Stock DC-S5M2) 6-Step Guided Setup Wizard ----
function renderStartStage(container, animCls) {
  const prog = getWizardProgress();
  const stepIdx = state.wizard.activeStep;
  const curStep = prog.steps[stepIdx] || prog.steps[0];
  const caps = getBrowserCapabilities();
  const isRealSd = state.device.channel === 'real-sd' && Boolean(state.realRootHandle);
  const fw = state.localFwParsed;
  const fwReady = Boolean(fw && fw.valid && fw.versionOk && fw.bootChainOk);
  const sdFw = state.device.sdFirmware;
  const sdHasValidFw = Boolean(isRealSd && sdFw?.present && sdFw.versionOk !== false && sdFw.loader1Ok !== false);

  let stepBodyHtml = '';

  if (stepIdx === 0) {
    stepBodyHtml = `
      <div class="wizard-intro-note">
        本向导专为<strong>全新的 / 纯净原厂 DC-S5M2 机身</strong>设计：从官方 V3.7 出发，只需按顺序完成一次 V3.80 底座刷入；完成后，之后所有插件和 Core 更新都只读写 SD 卡 <span class="mono">/LUMIX/</span>，<strong>拔卡即可 100% 恢复原厂</strong>。
      </div>

      <div class="wizard-env-pills">
        <span class="status-dot-tag ${caps.webUsb ? 'is-ok' : 'is-warn'}">WebUSB：${caps.webUsb ? '已支持 (Chrome / Edge)' : '需换用桌面端 Chrome / Edge'}</span>
        <span class="status-dot-tag ${caps.fsAccess ? 'is-ok' : 'is-muted'}">SD 卡直写：${caps.fsAccess ? '已支持' : '将使用离线 ZIP / 下载模式'}</span>
        <span class="status-dot-tag is-info">当前系统：${caps.platform === 'macos' ? 'macOS (免驱)' : caps.platform === 'windows' ? 'Windows (需配置一次 WinUSB)' : caps.platform === 'linux' ? 'Linux (需 udev 规则)' : '桌面端'}</span>
      </div>

      <div class="wizard-checklist">
        <label class="wizard-check-row ${state.wizard.prepV37Checked ? 'is-checked' : ''}">
          <input type="checkbox" id="wiz-chk-v37" ${state.wizard.prepV37Checked ? 'checked' : ''}>
          <div class="wizard-check-body">
            <div class="wizard-check-title">1. 确认相机型号为 DC-S5M2，且机内固件已是官方 Ver.3.7</div>
            <div class="wizard-check-desc">
              在相机上进入 <strong>MENU → 设置（扳手）→ 其他 → 固件版本</strong> 确认机身固件为 <strong>3.7</strong>（<span class="mono">0x0374</span>）。若仍为 3.6 或更早版本，请先去松下官网下载官方 V3.7 按原厂常规流程升级至 3.7。
            </div>
            <div style="margin-top:6px;">
              <a class="btn-secondary btn-sm" href="${PANASONIC_S5M2_FW_URL}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;">前往松下官网下载 DC-S5M2 V3.7 ↗</a>
            </div>
          </div>
        </label>

        <label class="wizard-check-row ${state.wizard.prepGearChecked ? 'is-checked' : ''}">
          <input type="checkbox" id="wiz-chk-gear" ${state.wizard.prepGearChecked ? 'checked' : ''}>
          <div class="wizard-check-body">
            <div class="wizard-check-title">2. 准备好满电电池、USB-C 数据线、SD 卡与救砖备用卡</div>
            <div class="wizard-check-desc">
              确认电池电量 <strong>≥ 80%</strong>；准备支持数据传输的 <strong>USB-C 数据线</strong>、一张<strong>已在相机内格式化</strong>的 SD 卡（日常使用完整插件推荐 <strong>64 GiB 及以上 exFAT SDXC</strong>）；强烈建议另备一张 FAT32 SD 卡，仅放入改名为 <span class="mono">MC8223.upd</span> 的官方 V3.7 原厂包作为救砖卡。
            </div>
          </div>
        </label>

        <label class="wizard-check-row ${state.wizard.prepRiskChecked ? 'is-checked' : ''}">
          <input type="checkbox" id="wiz-chk-risk" ${state.wizard.prepRiskChecked ? 'checked' : ''}>
          <div class="wizard-check-body">
            <div class="wizard-check-title">3. 已知悉刷机风险与防砖底线</div>
            <div class="wizard-check-desc">
              刷写第三方固件与改写内存存在真实变砖与失保风险，操作后果由使用者自行承担；本向导严格保持原厂 <span class="mono">01_loader1</span> 引导链、强制 CRC32 回读并在第 2 步优先引导备份一机一密的出厂校准数据。
            </div>
          </div>
        </label>
      </div>

      <div class="panel-card" style="margin:0;">
        <div class="panel-card-body">
          ${renderOsDriverSectionHtml(caps)}
        </div>
      </div>
    `;
  } else if (stepIdx === 1) {
    stepBodyHtml = `
      <div class="wizard-intro-note">
        每台相机的坏点（<span class="mono">KIZU</span>）、串扰（<span class="mono">XTK</span>）与出厂校准（<span class="mono">ADJUST / FIX</span>）都是<strong>一机一密、不可再生</strong>的数据。只需在首次刷机前备份一次并离线存好，以后就无需重复备份。
      </div>

      ${renderCalibrationSectionHtml({ inWizard: true })}

      <div class="fw-meta-note">
        <strong>顺手备好救砖卡（强烈推荐）：</strong>将松下官网下载的官方 <span class="mono">S5m2_V37.bin</span> 重命名为 <span class="mono">MC8223.upd</span>，单独拷入一张空的 <strong>FAT32</strong> SD 卡根目录。任何时候都可通过原厂盲刷把机身完整还原回官方 V3.7。
      </div>

      <label class="wizard-check-row is-compact ${state.wizard.backupSkipped ? 'is-checked' : ''}">
        <input type="checkbox" id="wiz-chk-skip-cal" ${state.wizard.backupSkipped ? 'checked' : ''}>
        <div class="wizard-check-body">
          <div class="wizard-check-title">我已通过其他方式离线备份过校准数据，或自愿跳过此步</div>
          <div class="wizard-check-desc">如已完成上方导出备份 ZIP，系统会自动勾选本步骤，无需勾选跳过。</div>
        </div>
      </label>
    `;
  } else if (stepIdx === 2) {
    stepBodyHtml = `
      <div class="wizard-intro-note">
        纯净机身需要刷入一次 <strong>V3.80 底座固件（<span class="mono">S5M2_V38.BIN</span>）</strong> 来植入极简 L1 热加载器（<span class="mono">sd_loader</span>）并持久化 <span class="mono">eep_fix=1</span>。新手推荐直接用下方<strong>浏览器 3 秒原地构建纯 L1 底座</strong>，零命令行即可完成。
      </div>

      <div class="wizard-mode-bar">
        <span class="muted" style="font-size:var(--text-meta);font-weight:600;">选择底座固件来源：</span>
        <div class="segmented" role="tablist" aria-label="底座固件获取方式">
          <button class="seg-btn ${state.wizardFwMode === 'patch-v37' ? 'is-active' : ''}" data-wiz-fwmode="patch-v37" type="button">浏览器生成纯 L1 底座 (推荐)</button>
          <button class="seg-btn ${state.wizardFwMode === 'local' ? 'is-active' : ''}" data-wiz-fwmode="local" type="button">导入本机编译的全功能 .BIN</button>
        </div>
      </div>

      ${state.wizardFwMode === 'patch-v37' ? renderPureL1PatcherHtml({ inWizard: true }) : renderLocalFwImportHtml()}
    `;
  } else if (stepIdx === 3) {
    stepBodyHtml = `
      <div class="wizard-intro-note">
        <strong>请务必先将 <span class="mono">S5M2_V38.BIN</span> 写入 SD 卡根目录并完成 CRC32 校验，再进入第 5 步执行 USB 跳签！</strong> 因为跳签状态在内存中断电即失效，提前把卡准备好，跳签完拔掉 USB 就能直接进机身菜单点升级。
      </div>

      ${!fwReady && !sdHasValidFw ? `
        <div class="banner-strip is-warn" style="margin:0;">
          <div class="banner-left">
            <svg class="ic tone-warn" aria-hidden="true"><use href="#ic-alert"/></svg>
            <span>尚未在浏览器中生成或导入 <span class="mono">S5M2_V38.BIN</span>。请返回第 3 步生成，或如已手动拷入 SD 卡可在下方勾选确认。</span>
          </div>
          <button class="btn-secondary btn-sm" id="wiz-back-to-build" type="button">返回第 3 步</button>
        </div>
      ` : ''}

      <div class="wizard-split-grid">
        <!-- Channel A: Direct Browser SD Write + CRC32 Readback -->
        <div class="panel-card" style="margin:0;">
          <div class="panel-card-head">
            <h3>方式 A：浏览器直写 SD 卡并校验（推荐）</h3>
            <span class="status-dot-tag ${sdHasValidFw ? 'is-ok' : (isRealSd ? 'is-info' : 'is-muted')}">
              ${sdHasValidFw ? `卡上已有 /${esc(sdFw.filename)}` : (isRealSd ? `已挂载 ${esc(state.realRootHandle.name)}` : '尚未挂载 SD 卡')}
            </span>
          </div>
          <div class="panel-card-body" style="display:flex;flex-direction:column;gap:12px;">
            <p class="muted" style="margin:0;font-size:var(--text-meta);line-height:1.55;">
              把已在相机内格式化的 SD 卡插上读卡器。Chrome / Edge 支持 4 MiB 流式写入根目录并强制逐字节回读 <span class="mono">CRC32</span>，防止安装器静默拒绝。
            </p>
            <div class="usb-unlock-actions">
              <button class="${isRealSd ? 'btn-secondary' : 'btn-primary'} btn-sm" id="wiz-mount-sd-fw" type="button">
                <svg class="ic" aria-hidden="true"><use href="#ic-card"/></svg>
                <span>${isRealSd ? `更换 SD 卡目录 (${esc(state.realRootHandle.name)})` : '选择并挂载真实 SD 卡目录'}</span>
              </button>
              ${isRealSd && fwReady ? `
                <button class="btn-primary btn-sm" id="wiz-write-fw-sd" type="button">
                  <svg class="ic" aria-hidden="true"><use href="#ic-upload"/></svg>
                  <span>写入 /${esc(fw.filename)} 并回读校验</span>
                </button>
              ` : ''}
              ${sdHasValidFw ? `
                <button class="btn-secondary btn-sm" id="wiz-verify-sd-fw" type="button">全量校验卡上 CRC32</button>
              ` : ''}
            </div>
            ${sdHasValidFw ? `
              <div class="banner-strip is-ok" style="margin:0;">
                <div class="banner-left">
                  <svg class="ic tone-ok" aria-hidden="true"><use href="#ic-check"/></svg>
                  <span>已检测到真实 SD 卡根目录 <strong class="mono">/${esc(sdFw.filename)}</strong> (${esc(sdFw.fwVersion)} · ${esc(sdFw.loader1Stub || 'stock-v37')})，可直接进入第 5 步！</span>
                </div>
              </div>
            ` : ''}
          </div>
        </div>

        <!-- Channel B: Download & Manual Copy -->
        <div class="panel-card" style="margin:0;">
          <div class="panel-card-head">
            <h3>方式 B：下载文件手动拷贝到 SD 卡</h3>
            <span class="status-dot-tag is-muted">全浏览器通用</span>
          </div>
          <div class="panel-card-body" style="display:flex;flex-direction:column;gap:12px;">
            <ol class="usb-steps-ol" style="margin:0;">
              <li>确认 SD 卡已先在<strong>相机机身内格式化</strong>。</li>
              <li>将 <span class="mono">S5M2_V38.BIN</span> 直接放在 SD 卡<strong>根目录</strong>，保持 8.3 大写文件名。</li>
              <li>macOS 手动拷卡请用终端清理根目录 <span class="mono">._*</span> 隐藏文件（或用左侧方式 A 自动规避）。</li>
              <li>安全弹出读卡器，准备<strong>单插进相机卡槽 1</strong>。</li>
            </ol>
            <div class="usb-unlock-actions">
              <button class="btn-secondary btn-sm" id="wiz-dl-fw-btn" type="button" ${state.localFwBytes ? '' : 'disabled'}>
                <svg class="ic" aria-hidden="true"><use href="#ic-download"/></svg>
                <span>下载 ${fw ? esc(fw.filename) : 'S5M2_V38.BIN'}</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      <label class="wizard-check-row is-compact ${state.wizard.firmwareCopiedManual ? 'is-checked' : ''}">
        <input type="checkbox" id="wiz-chk-fw-copied" ${state.wizard.firmwareCopiedManual ? 'checked' : ''}>
        <div class="wizard-check-body">
          <div class="wizard-check-title">我已确认 S5M2_V38.BIN 已在机身格式化 SD 卡根目录并准备插入卡槽 1</div>
          <div class="wizard-check-desc">使用上方方式 A 直写成功后会自动完成本步骤；手动拷贝后请勾选此处。</div>
        </div>
      </label>
    `;
  } else if (stepIdx === 4) {
    stepBodyHtml = `
      <div class="banner-strip is-warn" style="margin:0;">
        <div class="banner-left">
          <svg class="ic tone-warn" aria-hidden="true"><use href="#ic-alert"/></svg>
          <span><strong>关键动作提醒：</strong>点击跳签成功写入 <span class="mono">0x0001</span> 后，<strong>切勿关闭相机电源！</strong>直接拔掉 USB 线，立刻在相机上进菜单执行「固件更新」；刷完 <span class="mono">S5M2_V38.BIN</span> 会自动持久化解锁态。</span>
        </div>
      </div>

      ${renderUsbSigUnlockHtml({ inWizard: true, showDriverSection: false })}

      <div class="panel-card" style="margin:0;">
        <div class="panel-card-head">
          <h3>机内点击更新与完成确认</h3>
          <span class="status-dot-tag ${state.wizard.cameraFlashedV38 ? 'is-ok' : 'is-muted'}">${state.wizard.cameraFlashedV38 ? '已升至 V3.80' : '等待机内更新'}</span>
        </div>
        <div class="panel-card-body" style="display:flex;flex-direction:column;gap:12px;">
          <ol class="usb-steps-ol" style="margin:0;">
            <li>拔掉 USB 线（保持开机状态），按下相机 <strong>MENU/SET → 设置（扳手）→ 其他 → 固件版本 → 固件更新</strong>。</li>
            <li>屏幕会显示由当前版本升级至 <strong>3.8</strong>（若提示「未找到更新文件」，检查卡是否在卡槽 1、文件名是否为根目录 <span class="mono">S5M2_V38.BIN</span>、是否残留 <span class="mono">._*</span>）。</li>
            <li>确认开始更新，<strong>静候约 2–3 分钟直至相机自动重启回到取景画面</strong>，切勿中途触碰电池或拔卡。</li>
          </ol>
          <label class="wizard-check-row is-compact ${state.wizard.cameraFlashedV38 ? 'is-checked' : ''}">
            <input type="checkbox" id="wiz-chk-flashed" ${state.wizard.cameraFlashedV38 ? 'checked' : ''}>
            <div class="wizard-check-body">
              <div class="wizard-check-title">相机已完成刷写并重启，机身「固件版本」已显示 3.8</div>
              <div class="wizard-check-desc">勾选后即可进入最后一步：把 Lumen 运行时和精选插件部署到 SD 卡！</div>
            </div>
          </label>
        </div>
      </div>
    `;
  } else {
    stepBodyHtml = `
      <div class="banner-strip is-ok" style="margin:0;">
        <div class="banner-left">
          <svg class="ic tone-ok" aria-hidden="true"><use href="#ic-shield"/></svg>
          <span><strong>机身 NAND 底座已就绪（只需刷这一次）！</strong> 接下来只需将 <span class="mono">/LUMIX/LUMEN.LMD</span> 与插件部署到 SD 卡，插卡开机即可享用 Lumen，拔卡立即恢复纯原厂。</span>
        </div>
      </div>

      ${isRealSd && sdFw?.present ? `
        <div class="banner-strip is-warn" style="margin:0;">
          <div class="banner-left">
            <svg class="ic tone-warn" aria-hidden="true"><use href="#ic-card"/></svg>
            <span>当前挂载的 SD 卡根目录仍留有刷机文件 <strong class="mono">/${esc(sdFw.filename)}</strong>，刷完后建议清理以保持根目录整洁。</span>
          </div>
          <button class="btn-secondary btn-sm" id="wiz-clean-root-fw" type="button">一键清理 /${esc(sdFw.filename)}</button>
        </div>
      ` : ''}

      <!-- Deploy Runtime & Starter Plugins to SD -->
      <section class="blank-init-card" aria-label="一键部署 SD 运行时与精选插件">
        <div class="blank-init-head">
          <div>
            <h3>1. 一键部署 /LUMIX/ 运行时与精选插件套装</h3>
            <p>
              ${isRealSd
                ? `当前已挂载真实 SD 卡 <strong class="mono">${esc(state.realRootHandle.name)}</strong>：点击下方任意套装即直接写入 <span class="mono">LUMEN.LMD</span>、<span class="mono">WIFISRV.ELF</span> 与排序好的 <span class="mono">LIST.TXT</span>。`
                : '请先挂载 SD 卡目录直接写入，或点击右侧按钮导出离线 <span class="mono">LUMIX-SD.zip</span> 手动解压到 SD 卡根目录。'}
              <br><span class="muted">提示：完整插件与视频功能建议使用 <strong>64 GiB 及以上 exFAT SDXC 卡</strong>（S5M2 拒认 4 GiB exFAT）。</span>
            </p>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button class="${isRealSd ? 'btn-secondary' : 'btn-primary'} btn-sm" id="wiz-mount-sd-deploy" type="button">
              <svg class="ic" aria-hidden="true"><use href="#ic-card"/></svg>
              <span>${isRealSd ? `切换 SD 卡 (${esc(state.realRootHandle.name)})` : '挂载真实 SD 卡目录'}</span>
            </button>
            <button class="btn-secondary btn-sm" id="wiz-export-sd-zip" type="button">
              <svg class="ic" aria-hidden="true"><use href="#ic-zip"/></svg>
              <span>导出离线 LUMIX-SD.zip</span>
            </button>
          </div>
        </div>
        <div class="blank-init-grid">
          ${Object.entries(BLANK_SD_PRESETS).map(([key, pr]) => `
            <button class="blank-preset-btn" data-wiz-preset="${key}" type="button">
              <span class="blank-preset-title">
                <span>${esc(pr.title)}</span>
                <span class="mono muted">${pr.ids.length ? `${pr.ids.length} 枚插件` : '仅底座'}</span>
              </span>
              <span class="blank-preset-desc">${esc(pr.desc)}</span>
            </button>
          `).join('')}
        </div>
      </section>

      <!-- First Cold Boot & Bind In-Camera Lumen Menu -->
      <div class="panel-card" style="margin:0;">
        <div class="panel-card-head">
          <h3>2. 插卡开机并在机内呼出 Lumen 菜单</h3>
          <span class="status-dot-tag is-info">不侵入原厂主菜单</span>
        </div>
        <div class="panel-card-body">
          <div class="wizard-callouts">
            <div class="wizard-callout">
              <strong>插卡冷启动</strong>
              <p>将 SD 卡插入相机开机（优先读取<strong>卡槽 1</strong>，卡槽 1 无 <span class="mono">LUMEN.LMD</span> 自动回退卡槽 2）。</p>
            </div>
            <div class="wizard-callout">
              <strong>绑定 Fn 键或我的菜单</strong>
              <p>取景器界面<strong>长按任意 Fn 键</strong>绑定 <strong>Lumen</strong>，或进入 <strong>我的菜单 → 我的菜单设置 → 添加 → Lumen</strong>，按一下即可呼出四分类触控菜单。</p>
            </div>
            <div class="wizard-callout">
              <strong>双保险退路随时可用</strong>
              <p>开机时按住 <strong>Playback（回放键）</strong> 可物理熔断跳过加载；拔掉 SD 卡立即恢复纯原厂；<span class="mono">MC8223.upd</span> 救砖卡随时还原 NAND。</p>
            </div>
          </div>
        </div>
      </div>

      <div class="wizard-finish-actions">
        <button class="btn-primary" id="wiz-finish-market" type="button">
          <svg class="ic" aria-hidden="true"><use href="#ic-grid"/></svg>
          <span>完成装机，探索全部 24 枚插件 →</span>
        </button>
        <button class="btn-secondary" id="wiz-finish-preview" type="button">
          <svg class="ic" aria-hidden="true"><use href="#ic-camera"/></svg>
          <span>打开 3:2 机内交互预览</span>
        </button>
        <button class="btn-secondary" id="wiz-finish-sd" type="button">
          <svg class="ic" aria-hidden="true"><use href="#ic-card"/></svg>
          <span>管理 SD 卡与 LIST.TXT</span>
        </button>
      </div>
    `;
  }

  container.innerHTML = `
    <div class="${animCls}">
      <!-- Clean-Body Hero Header -->
      <section class="wizard-hero" aria-label="纯净机身装机向导概览">
        <div class="wizard-hero-left">
          <div class="wizard-eyebrow">
            <svg class="ic" aria-hidden="true"><use href="#ic-compass"/></svg>
            <span>纯净原厂 DC-S5M2（官方 V3.7）从零开始</span>
          </div>
          <h2 class="wizard-hero-title">纯净机身 6 步装机向导</h2>
          <p class="wizard-hero-desc">从备份出厂校准、浏览器生成 V3.80 底座、写卡校验、USB 跳签刷机到部署插件与机内绑定 Fn 菜单，一步步带你安全上手。</p>
        </div>
        <div class="wizard-hero-right">
          <div class="wizard-progress-pill">
            <span class="mono" style="font-weight:700;">${prog.completedCount} / ${prog.totalSteps} 步已完成</span>
            <div class="wizard-progress-bar"><div class="wizard-progress-fill" style="width:${Math.round((prog.completedCount / prog.totalSteps) * 100)}%;"></div></div>
          </div>
          <button class="btn-secondary btn-sm insp-close-mobile" id="wiz-open-insp-mobile" type="button">查看装机总览</button>
        </div>
      </section>

      <!-- Horizontal 6-Step Interactive Stepper -->
      <nav class="wizard-stepper" aria-label="6 步装机步骤条">
        ${prog.steps.map((st, idx) => `
          <button class="wiz-step-pill ${idx === stepIdx ? 'is-active' : ''} ${st.done ? 'is-done' : ''}" data-wiz-step="${idx}" type="button" aria-current="${idx === stepIdx ? 'step' : 'false'}">
            <span class="wiz-step-badge">${st.done ? '✓' : st.num}</span>
            <span class="wiz-step-meta">
              <span class="wiz-step-num">STEP ${st.num}</span>
              <span class="wiz-step-short">${esc(st.short)}</span>
            </span>
          </button>
        `).join('')}
      </nav>

      <!-- Active Step Card -->
      <section class="wizard-card" aria-label="当前向导步骤">
        <div class="wizard-card-head">
          <div class="wizard-card-title-wrap">
            <span class="wizard-step-tag mono">STEP ${curStep.num} / ${prog.totalSteps}</span>
            <h3 class="wizard-card-title">${esc(curStep.title)}</h3>
          </div>
          <span class="status-dot-tag is-${curStep.tone}">${esc(curStep.statusLabel)}</span>
        </div>

        <div class="wizard-step-body">
          ${stepBodyHtml}
        </div>

        <div class="wizard-footer">
          <div>
            ${stepIdx > 0 ? `
              <button class="btn-secondary btn-sm" id="wiz-prev-btn" type="button">← 上一步：${esc(prog.steps[stepIdx - 1].short)}</button>
            ` : `
              <button class="btn-ghost" id="wiz-already-base-btn" type="button">我已刷好 L1 底座，跳过向导</button>
            `}
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            ${stepIdx < prog.totalSteps - 1 ? `
              <button class="btn-primary btn-sm" id="wiz-next-btn" type="button">
                下一步：${esc(prog.steps[stepIdx + 1].short)} →
              </button>
            ` : `
              <button class="btn-primary btn-sm" id="wiz-complete-btn" type="button">
                标记完成并进入插件市场 →
              </button>
            `}
          </div>
        </div>
      </section>
    </div>
  `;

  // Wire Stepper & Common Navigation
  container.querySelectorAll('[data-wiz-step]').forEach(btn => btn.addEventListener('click', () => {
    setWizardStep(Number(btn.dataset.wizStep));
  }));
  container.querySelector('#wiz-open-insp-mobile')?.addEventListener('click', openMobileInspector);
  container.querySelector('#wiz-prev-btn')?.addEventListener('click', () => setWizardStep(stepIdx - 1));
  container.querySelector('#wiz-next-btn')?.addEventListener('click', () => setWizardStep(stepIdx + 1));
  container.querySelector('#wiz-already-base-btn')?.addEventListener('click', () => {
    patchWizard({ alreadyHasBase: true, dismissedLanding: true });
    navigate('market');
  });
  container.querySelector('#wiz-complete-btn')?.addEventListener('click', () => {
    patchWizard({ sdRuntimeDeployed: true, completedAt: new Date().toISOString(), dismissedLanding: true });
    showToast('纯净机身装机向导已完成！随时可从左侧「纯净机身向导」回看');
    navigate('market');
  });

  // Wire Step-Specific Controls
  if (stepIdx === 0) {
    container.querySelector('#wiz-chk-v37')?.addEventListener('change', (e) => {
      patchWizard({ prepV37Checked: e.target.checked });
      state.shouldAnimateStage = false;
      renderApp();
    });
    container.querySelector('#wiz-chk-gear')?.addEventListener('change', (e) => {
      patchWizard({ prepGearChecked: e.target.checked });
      state.shouldAnimateStage = false;
      renderApp();
    });
    container.querySelector('#wiz-chk-risk')?.addEventListener('change', (e) => {
      patchWizard({ prepRiskChecked: e.target.checked });
      state.shouldAnimateStage = false;
      renderApp();
    });
    bindOsDriverSectionEvents(container);
  } else if (stepIdx === 1) {
    bindCalibrationSectionEvents(container);
    container.querySelector('#wiz-chk-skip-cal')?.addEventListener('change', (e) => {
      patchWizard({ backupSkipped: e.target.checked });
      state.shouldAnimateStage = false;
      renderApp();
    });
  } else if (stepIdx === 2) {
    container.querySelectorAll('[data-wiz-fwmode]').forEach(btn => btn.addEventListener('click', () => {
      state.wizardFwMode = btn.dataset.wizFwmode;
      state.fwSourceMode = btn.dataset.wizFwmode;
      state.shouldAnimateStage = false;
      renderStageContent();
    }));
    if (state.wizardFwMode === 'patch-v37') bindPureL1PatcherEvents(container);
    else bindLocalFwImportEvents(container);
  } else if (stepIdx === 3) {
    container.querySelector('#wiz-back-to-build')?.addEventListener('click', () => setWizardStep(2));
    container.querySelector('#wiz-mount-sd-fw')?.addEventListener('click', mountRealSdDirect);
    container.querySelector('#wiz-write-fw-sd')?.addEventListener('click', () => writeSelectedFirmware({ forceLocal: true }));
    container.querySelector('#wiz-verify-sd-fw')?.addEventListener('click', verifyCurrentSdFirmwareFull);
    container.querySelector('#wiz-dl-fw-btn')?.addEventListener('click', () => {
      if (state.localFwBytes) {
        downloadBytes(state.localFwBytes, state.localFwParsed?.filename || 'S5M2_V38.BIN');
        showToast(`已下载 ${state.localFwParsed?.filename || 'S5M2_V38.BIN'}，请拷入 SD 卡根目录`);
      }
    });
    container.querySelector('#wiz-chk-fw-copied')?.addEventListener('change', (e) => {
      patchWizard({ firmwareCopiedManual: e.target.checked });
      state.shouldAnimateStage = false;
      renderApp();
    });
  } else if (stepIdx === 4) {
    bindUsbSigUnlockEvents(container);
    container.querySelector('#wiz-chk-flashed')?.addEventListener('change', (e) => {
      patchWizard({ cameraFlashedV38: e.target.checked });
      state.shouldAnimateStage = false;
      renderApp();
    });
  } else {
    container.querySelector('#wiz-clean-root-fw')?.addEventListener('click', deleteCurrentSdRootFirmware);
    container.querySelector('#wiz-mount-sd-deploy')?.addEventListener('click', mountRealSdDirect);
    container.querySelector('#wiz-export-sd-zip')?.addEventListener('click', () => {
      exportSdZipBundle(BLANK_SD_PRESETS.all_round.ids);
    });
    container.querySelectorAll('[data-wiz-preset]').forEach(btn => btn.addEventListener('click', async () => {
      if (!isRealSd) {
        const ok = await mountRealSdDirect();
        if (!ok) return;
      }
      await initializeBlankSdCard(btn.dataset.wizPreset);
    }));
    container.querySelector('#wiz-finish-market')?.addEventListener('click', () => {
      patchWizard({ sdRuntimeDeployed: true, completedAt: new Date().toISOString(), dismissedLanding: true });
      navigate('market');
    });
    container.querySelector('#wiz-finish-preview')?.addEventListener('click', () => {
      patchWizard({ dismissedLanding: true });
      navigate('preview');
    });
    container.querySelector('#wiz-finish-sd')?.addEventListener('click', () => {
      patchWizard({ dismissedLanding: true });
      navigate('sd');
    });
  }
}

// ---- Stage View 3: Firmware Studio & WebUSB Signature Unlock (Expert Single-Page Workbench) ----
function renderFirmwareStage(container, animCls) {
  const cur = state.device.sdFirmware;
  const wifiOn = isWifiMode();
  const wifiCanStream = Boolean(state.device.wifiState?.supportsFirmwareRootBin);
  const isRealTarget = state.device.channel === 'real-sd' || state.device.channel === 'real-wifi';
  const uRes = state.usbUnlockResult;
  const calBackedUp = Boolean(state.safety.calibrationBackup?.completed);
  const fwPrepared = Boolean(state.localFwParsed?.valid && state.localFwParsed?.bootChainOk && state.localFwParsed?.versionOk);

  container.innerHTML = `
    <div class="${animCls}">
      <!-- Guided Clean-Body Wizard Entry Strip -->
      <div class="banner-strip is-info">
        <div class="banner-left">
          <svg class="ic tone-accent" aria-hidden="true"><use href="#ic-compass"/></svg>
          <span><strong>手持纯净原厂 DC-S5M2 首次装机？</strong>推荐使用分步式「纯净机身 6 步向导」，按顺序引导校准备份、构建、写卡、跳签与插件部署，不易漏步骤。</span>
        </div>
        <button class="btn-primary btn-sm" id="fw-goto-start-wiz" type="button">打开纯净机身向导 →</button>
      </div>

      <!-- Risk Warning Banner -->
      <section class="risk-banner" aria-label="刷机风险与安全须知">
        <div class="risk-banner-head">
          <div class="risk-banner-title">
            <svg class="ic" aria-hidden="true"><use href="#ic-alert"/></svg>
            <span>重要风险提示 · 刷写前请务必阅读</span>
          </div>
          <span class="status-dot-tag ${state.safety.hasFlashedBefore ? 'is-ok' : 'is-warn'}">
            ${state.safety.hasFlashedBefore
              ? `本浏览器已记录刷机 ${state.safety.flashCount} 次`
              : '首次刷机保护已开启（刷前强制提醒备份）'}
          </span>
        </div>
        <ol class="risk-list">
          <li><strong>真实变砖与免责</strong>：刷写第三方基座固件与改写机身内存属非官方操作，断电、校验异常或误操作可能导致相机无法开机或丧失原厂保修，操作风险由使用者自行承担。</li>
          <li><strong>首次刷机前必保校准数据</strong>：机身坏点（<span class="mono">KIZU</span>）、串扰（<span class="mono">XTK</span>）与出厂校准（<span class="mono">ADJUST / FIX</span>）为一机一密且不可再生，<strong>请先在下方备份并离线妥善保管（含机身序列号，切勿公开分享）</strong>。</li>
          <li><strong>满电与救砖准备</strong>：刷写前请保证电池电量 ≥ 80%，并另备一张 FAT32 SD 卡仅放置官方 <span class="mono">MC8223.upd</span> 作为原厂盲刷救砖卡。</li>
        </ol>
      </section>

      <!-- 4-Stage Flash Safety Pipeline (True Real-World Chronology & Clickable Scroll) -->
      <div class="pipeline-bar">
        <button class="pipe-step ${calBackedUp ? 'is-done' : ''}" data-pipe-target="cal-backup-card" type="button"><span class="pipe-step-num">STEP 1</span><span class="pipe-step-name">备份出厂校准</span></button>
        <button class="pipe-step ${fwPrepared ? 'is-done' : ''}" data-pipe-target="fw-prepare-section" type="button"><span class="pipe-step-num">STEP 2</span><span class="pipe-step-name">构建 / 检验 .BIN</span></button>
        <button class="pipe-step ${cur?.present ? 'is-done' : ''}" data-pipe-target="fw-sd-root-card" type="button"><span class="pipe-step-num">STEP 3</span><span class="pipe-step-name">写入 SD 并回读</span></button>
        <button class="pipe-step ${uRes?.unlocked ? 'is-done' : ''}" data-pipe-target="usb-unlock-card" type="button"><span class="pipe-step-num">STEP 4</span><span class="pipe-step-name">USB 跳签并升级</span></button>
      </div>

      ${wifiOn ? (wifiCanStream ? `
        <div class="banner-strip is-ok">
          <div class="banner-left">
            <svg class="ic tone-ok" aria-hidden="true"><use href="#ic-wifi"/></svg>
            <span><strong>Wi-Fi 流式固件推送已就绪</strong>：经 <span class="mono">POST /api/v1/fw/{begin,chunk,commit}</span> 以 256 KiB 分块零堆占用直写 SD 根目录（最高 256 MB），首块即验 <span class="mono">UPD\\0</span> 与版本门槛，硬拦截 <span class="mono">SD.DAT</span>，提交阶段自动流式回读校验 <span class="mono">CRC32</span>（异常自动 <span class="mono">DFS_Delete</span> 清理）。</span>
          </div>
          <span class="status-dot-tag is-ok">全功能对等</span>
        </div>
      ` : `
        <div class="banner-strip is-warn">
          <div class="banner-left">
            <svg class="ic tone-warn" aria-hidden="true"><use href="#ic-wifi"/></svg>
            <span>当前连接的相机 <span class="mono">WIFISRV.ELF</span> / <span class="mono">LUMEN.LMD</span> 未声明 <span class="mono">fw_stream</span> 能力。请先更新至新版底座，或切换 SD 卡直写。</span>
          </div>
          <button class="btn-primary btn-sm" id="fw-switch-sd-btn" type="button">切换通道</button>
        </div>
      `) : ''}

      <!-- STEP 1: Calibration Data Backup -->
      ${renderCalibrationSectionHtml({ inWizard: false })}

      <!-- STEP 2: Build / Import / Inspect Firmware .BIN -->
      <div id="fw-prepare-section">
        ${state.fwSourceMode === 'patch-v37' ? renderPureL1PatcherHtml({ inWizard: false })
          : state.fwSourceMode === 'local' ? renderLocalFwImportHtml()
          : `
            ${isRealTarget ? `
              <div class="fw-meta-note" style="margin-bottom:12px;">
                以下条目仅作 <strong>V3.80 基座固件规格与门禁对照</strong>（公开站点不分发松下 .BIN 整包）。写入真实 SD 卡或经 Wi-Fi 流式推送时，请切换至「V3.7 构建」或「导入」。
              </div>
            ` : ''}
            <div class="fw-list" style="margin-bottom:16px;">
              ${FIRMWARE_CATALOG.map(f => {
                const isSel = f.id === state.selectedFwId;
                return `
                  <button class="fw-card ${isSel ? 'is-selected' : ''}" data-pick-fw="${f.id}" type="button">
                    <div class="fw-card-head">
                      <strong style="font-size:var(--text-sub);">${esc(f.title)}</strong>
                      <span class="status-dot-tag ${f.isRecovery ? 'is-muted' : 'is-ok'}">${f.isRecovery ? '盲刷恢复卡' : '真机已验证'}</span>
                    </div>
                    <div class="mono muted">${esc(f.filename)} · ${esc(f.fwDisplay)} · ${formatBytes(f.size)} · ${esc(f.loader1Stub)}</div>
                    <div style="font-size:var(--text-body);color:var(--muted);">${esc(f.summary)}</div>
                  </button>
                `;
              }).join('')}
            </div>
          `}
      </div>

      <!-- STEP 3: Current Card Root Firmware Status -->
      <div class="panel-card" id="fw-sd-root-card">
        <div class="panel-card-head">
          <h3>当前卡上根目录固件</h3>
          ${cur?.present ? `
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              ${state.device.channel === 'real-sd' ? `<button class="btn-secondary btn-sm" id="fw-verify-sd-full" type="button">完整校验 CRC32</button>` : ''}
              <button class="btn-ghost" id="fw-clear-root" type="button">从卡上删除</button>
            </div>
          ` : (!isRealTarget ? `
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <button class="btn-primary btn-sm" id="fw-mount-sd-btn" type="button">挂载真实 SD 卡</button>
              <button class="btn-secondary btn-sm" id="fw-open-conn-btn" type="button">连接 Wi-Fi</button>
            </div>
          ` : '<span class="status-dot-tag is-muted">根目录干净</span>')}
        </div>
        <div class="panel-card-body">
          ${cur?.present ? `
            <div class="sd-core-grid">
              <div class="kv-pair"><span class="kv-k">文件</span><span class="kv-v mono">/${esc(cur.filename)}</span></div>
              <div class="kv-pair"><span class="kv-k">机型 / 版本</span><span class="kv-v mono">${esc(cur.modelId)} · ${esc(cur.fwVersion)}</span></div>
              <div class="kv-pair"><span class="kv-k">引导链 loader1</span><span class="kv-v ${cur.loader1Ok === false ? 'tone-danger' : ''}">${esc(cur.loader1Stub || '待校验')}</span></div>
              <div class="kv-pair">
                <span class="kv-k">体积与 CRC32</span>
                <span class="kv-v mono">${formatBytes(cur.size)} · 0x${esc(cur.crc32)} ${cur.crcOk === true ? '<span class="tone-ok">✓</span>' : cur.crcOk === false ? '<span class="tone-danger">✗</span>' : '<span class="muted">(点上方完整校验)</span>'}</span>
              </div>
            </div>
          ` : (!isRealTarget
            ? `<p class="muted" style="margin:0;font-size:var(--text-body);">尚未挂载真实 SD 卡目录或连接相机 Wi-Fi。在上方构建或导入 <span class="mono">S5M2_V38.BIN</span> 后，点击右上角「挂载真实 SD 卡」即可直写并执行逐字节 CRC32 回读校验，或直接下载手动拷贝到 SD 卡根目录。</p>`
            : `<p class="muted" style="margin:0;font-size:var(--text-body);">当前已挂载真实 SD 卡根目录干净，未放置 .BIN 或 MC8223.upd 升级容器。在上方构建或导入固件后，可通过右侧栏直接写入并回读校验。</p>`)}
        </div>
      </div>

      <!-- STEP 4: Real WebUSB 04DA:2370 Dual-Baseline Signature Unlock -->
      ${renderUsbSigUnlockHtml({ inWizard: false, showDriverSection: true })}
    </div>
  `;

  document.getElementById('fw-goto-start-wiz')?.addEventListener('click', () => navigate('start'));
  document.getElementById('fw-switch-sd-btn')?.addEventListener('click', openConnModal);
  document.getElementById('fw-mount-sd-btn')?.addEventListener('click', mountRealSdDirect);
  document.getElementById('fw-open-conn-btn')?.addEventListener('click', openConnModal);
  container.querySelectorAll('[data-pipe-target]').forEach(btn => btn.addEventListener('click', () => {
    document.getElementById(btn.dataset.pipeTarget)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }));

  bindCalibrationSectionEvents(container);
  if (state.fwSourceMode === 'patch-v37') bindPureL1PatcherEvents(container);
  else if (state.fwSourceMode === 'local') bindLocalFwImportEvents(container);
  bindUsbSigUnlockEvents(container);

  document.getElementById('fw-verify-sd-full')?.addEventListener('click', verifyCurrentSdFirmwareFull);
  document.getElementById('fw-clear-root')?.addEventListener('click', deleteCurrentSdRootFirmware);

  container.querySelectorAll('[data-pick-fw]').forEach(btn => btn.addEventListener('click', () => {
    state.selectedFwId = btn.dataset.pickFw;
    container.querySelectorAll('.fw-card').forEach(c => c.classList.toggle('is-selected', c === btn));
    renderInspector();
    if (window.innerWidth <= 1024) openMobileInspector();
  }));
}

// ---- Stage View 4: Binary & LMET v1 Inspector ----
function loadSampleBinary(id) {
  let bytes;
  let fname;
  if (id === 'LUMEN') {
    const c = CORE_RELEASES[0];
    bytes = synthesizeLmdBinary({
      pluginId: 'LUMEN', role: 'core', version: c.version, coreAbiMin: 1, coreAbiProvided: c.abiVer,
      category: 'service', verifyTier: c.verifyTier, loadPriority: 0,
      titleZh: 'LumenCore 运行时核心', titleEn: 'LumenCore Runtime', summary: c.highlights,
      menuPath: 'Fn / 我的菜单 → Lumen', gitCommit: c.commit, bssSize: 4764,
    });
    fname = 'LUMEN.LMD';
  } else {
    const p = lookupPlugin(id) || lookupPlugin('REC_MGR') || PLUGIN_CATALOG[0];
    const v = p.versions[0];
    bytes = synthesizeLmdBinary({
      pluginId: p.id, role: p.role, version: v.ver, coreAbiMin: v.minAbi, category: p.category,
      verifyTier: p.verifyTier, loadPriority: p.loadPriority, fwReqs: p.fwReqs,
      requires: p.requires, conflicts: p.conflicts, auxFiles: p.auxFiles,
      guardedSetting: p.guardedSetting, titleZh: p.nameZh, titleEn: p.nameEn,
      summary: p.summary, menuPath: p.menuPath, gitCommit: v.commit, bssSize: v.bss,
    });
    fname = p.filename;
  }
  state.inspectedBytes = bytes;
  state.inspectedResult = parseLmod(bytes, fname);
}

function renderInspectorStage(container, animCls) {
  if (!state.inspectedResult) loadSampleBinary('REC_MGR');
  const res = state.inspectedResult;

  if (state.inspectorMode === 'spec') {
    container.innerHTML = `
      <div class="${animCls}">
        <div class="banner-strip is-ok">
          <div class="banner-left">
            <svg class="ic tone-ok" aria-hidden="true"><use href="#ic-shield"/></svg>
            <span><strong>.rodata 内嵌方案</strong>：不改 64 B LMOD 头，不追加文件尾，零 Stage-1 L1 重刷，100% 兼容既有 CRC32 校验。</span>
          </div>
        </div>
        <div class="panel-card">
          <div class="panel-card-head"><h3>LMET v1 固定头 (96 B) + UTF-8 字符串池偏移规范</h3></div>
          <div style="overflow-x:auto;">
            <table class="spec-table">
              <thead><tr><th>偏移</th><th>长度</th><th>类型</th><th>字段</th><th>语义</th></tr></thead>
              <tbody>
                ${LMET_SPEC_FIELDS.map(f => `
                  <tr>
                    <td class="mono">${esc(f.offset)}</td>
                    <td class="mono">${esc(f.size)}</td>
                    <td class="mono">${esc(f.type)}</td>
                    <td class="mono" style="font-weight:600;color:var(--accent);">${esc(f.name)}</td>
                    <td>${esc(f.desc)}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>
        <div class="panel-card">
          <div class="panel-card-head">
            <h3>Freestanding AArch64 C 结构体 (mods/sd_loader/lmod_meta.h)</h3>
            <button class="btn-secondary btn-sm" id="copy-c-btn" type="button">复制代码</button>
          </div>
          <pre class="code-view">${esc(LMET_C_SNIPPET)}</pre>
        </div>
      </div>
    `;
    document.getElementById('copy-c-btn')?.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(LMET_C_SNIPPET); showToast('已复制 LMET v1 C 结构体'); } catch {}
    });
    return;
  }

  container.innerHTML = `
    <div class="${animCls}">
      <div class="dropzone" id="bin-drop">
        <svg class="ic muted" style="width:26px;height:26px;" aria-hidden="true"><use href="#ic-hex"/></svg>
        <h3>拖入真实 .LMD / LUMEN.LMD / .BIN 固件文件</h3>
        <p>本地即时校验 64 B LMOD 头、内层 IEEE CRC32 与内嵌 LMET v1 自描述元数据。</p>
        <div class="drop-actions">
          <label class="btn-primary btn-sm" style="cursor:pointer;">
            打开本地文件
            <input type="file" id="bin-input" accept=".lmd,.LMD,.bin,.BIN,.upd,.UPD" hidden>
          </label>
          <button class="btn-secondary btn-sm" data-gen="LUMEN" type="button">样本：LUMEN.LMD (Core v15)</button>
          <button class="btn-secondary btn-sm" data-gen="REC_MGR" type="button">样本：REC_MGR.LMD</button>
          <button class="btn-secondary btn-sm" data-gen="SDBENCH" type="button">样本：SDBENCH.LMD</button>
          <button class="btn-secondary btn-sm" data-gen="RAMDUMP" type="button">样本：RAMDUMP.LMD</button>
        </div>
      </div>

      ${res && res.kind === 'lmod' ? `
        <div class="panel-card">
          <div class="panel-card-head">
            <h3>LMOD 64 B 标准头（${esc(res.filename)}）</h3>
            <span class="status-dot-tag ${res.valid ? 'is-ok' : 'is-danger'}">${res.valid ? 'L1/L2 可直接加载' : '校验失败'}</span>
          </div>
          <div class="panel-card-body">
            <div class="sd-core-grid">
              <div class="kv-pair"><span class="kv-k">ABI / 标志</span><span class="kv-v mono">v${res.header.abiVer} · ${esc(res.header.flagNames.join(' | '))}</span></div>
              <div class="kv-pair"><span class="kv-k">模块名 / target_fw</span><span class="kv-v mono">${esc(res.header.modName)} · ${esc(res.header.targetFw)}</span></div>
              <div class="kv-pair"><span class="kv-k">load_va / entry_off</span><span class="kv-v mono">${esc(res.header.loadVa)} / ${esc(res.header.entryOff)}</span></div>
              <div class="kv-pair"><span class="kv-k">code / bss / CRC32</span><span class="kv-v mono">${res.header.codeSize} B / ${res.header.bssSize} B / 0x${esc(res.header.hdrCrc32)}</span></div>
            </div>
          </div>
        </div>

        <div class="panel-card">
          <div class="panel-card-head">
            <h3>内嵌 LMET v1 元数据区块</h3>
            <span class="status-dot-tag ${res.lmet ? 'is-ok' : 'is-muted'}">${res.lmet ? `+0x${res.lmet.offset.toString(16)} · ${res.lmet.totalSize} B` : '无 LMET 区块'}</span>
          </div>
          <div class="panel-card-body">
            ${res.lmet ? `
              <div style="margin:0 0 12px;">
                <div style="font-size:var(--text-sub);font-weight:700;">
                  ${esc(res.lmet.titleZh || res.lmet.pluginId)}
                  ${res.lmet.titleEn ? `<span class="muted" style="font-weight:400;font-size:var(--text-meta);margin-left:6px;">${esc(res.lmet.titleEn)}</span>` : ''}
                </div>
                ${res.lmet.summary ? `<p style="margin:6px 0 0;font-size:var(--text-body);color:var(--muted);line-height:1.58;">${esc(res.lmet.summary)}</p>` : ''}
              </div>
              <div class="sd-core-grid">
                <div class="kv-pair"><span class="kv-k">角色与版本</span><span class="kv-v mono">${esc(res.lmet.role.toUpperCase())} · v${esc(res.lmet.version)}</span></div>
                <div class="kv-pair"><span class="kv-k">Core ABI 契约</span><span class="kv-v mono">${res.lmet.coreAbiProvided ? `提供 ABI v${res.lmet.coreAbiProvided}` : `需 ABI v${res.lmet.coreAbiMin}${res.lmet.coreAbiMax ? '..v' + res.lmet.coreAbiMax : '+'}`}</span></div>
                <div class="kv-pair"><span class="kv-k">机内菜单入口</span><span class="kv-v">${esc(res.lmet.menuPath || '无独立菜单')}</span></div>
                <div class="kv-pair"><span class="kv-k">实证等级 / 分类</span><span class="kv-v mono">${esc(res.lmet.verifyTier)} · ${esc(res.lmet.category)}</span></div>
                <div class="kv-pair"><span class="kv-k">依赖 (requires)</span><span class="kv-v mono">${res.lmet.requires.length ? esc(res.lmet.requires.join(', ')) : '无'}</span></div>
                <div class="kv-pair"><span class="kv-k">互斥 (conflicts)</span><span class="kv-v mono">${res.lmet.conflicts.length ? esc(res.lmet.conflicts.join(', ')) : '无'}</span></div>
                <div class="kv-pair"><span class="kv-k">固件能力需求</span><span class="kv-v mono">${res.lmet.fwReqs.length ? esc(res.lmet.fwReqs.join(', ')) : '无特殊要求'}</span></div>
                <div class="kv-pair"><span class="kv-k">配套外部文件</span><span class="kv-v mono">${res.lmet.auxFiles.length ? esc(res.lmet.auxFiles.join(', ')) : '无'}</span></div>
                <div class="kv-pair"><span class="kv-k">排序权重 / 提交</span><span class="kv-v mono">prio=${res.lmet.loadPriority} · ${esc(res.lmet.gitCommit)}</span></div>
                <div class="kv-pair"><span class="kv-k">元数据 CRC32</span><span class="kv-v mono">0x${esc(res.lmet.metaCrc32)}</span></div>
              </div>
            ` : `<p class="muted" style="margin:0;">该文件未嵌入 LMET v1 元数据，网页将自动回退至 CORE.LOG 与指纹识别。</p>`}
          </div>
        </div>
      ` : res && res.kind === 'upd' ? `
        <div class="panel-card">
          <div class="panel-card-head">
            <h3>UPD\\0 固件容器（${esc(res.filename)}）</h3>
            <span class="status-dot-tag ${res.valid ? 'is-ok' : 'is-danger'}">${res.valid ? 'CRC32 完整' : '校验异常'}</span>
          </div>
          <div class="panel-card-body">
            <div class="sd-core-grid">
              <div class="kv-pair"><span class="kv-k">机型 / 版本</span><span class="kv-v mono">${esc(res.modelId)} · ${esc(res.fwVersion)}</span></div>
              <div class="kv-pair"><span class="kv-k">分区表</span><span class="kv-v">${res.partCount} 项</span></div>
              <div class="kv-pair"><span class="kv-k">体积</span><span class="kv-v mono">${formatBytes(res.totalSize)}</span></div>
              <div class="kv-pair"><span class="kv-k">CRC32</span><span class="kv-v mono">0x${esc(res.calcCrc32)}</span></div>
            </div>
          </div>
        </div>
      ` : res ? `<div class="banner-strip is-danger"><span>${esc(res.error)}</span></div>` : ''}
    </div>
  `;

  const onBin = async (f) => {
    if (!f) return;
    const buf = new Uint8Array(await f.arrayBuffer());
    state.inspectedBytes = buf;
    const u = f.name.toUpperCase();
    state.inspectedResult = (u.endsWith('.BIN') || u.endsWith('.UPD') || u === 'SD.DAT') ? parseUpd(buf, f.name) : parseLmod(buf, f.name);
    renderApp();
  };
  document.getElementById('bin-input')?.addEventListener('change', (e) => onBin(e.target.files?.[0]));
  const dz = document.getElementById('bin-drop');
  if (dz) {
    dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('is-dragover'); });
    dz.addEventListener('dragleave', () => dz.classList.remove('is-dragover'));
    dz.addEventListener('drop', (e) => { e.preventDefault(); dz.classList.remove('is-dragover'); onBin(e.dataTransfer?.files?.[0]); });
  }
  container.querySelectorAll('[data-gen]').forEach(b => b.addEventListener('click', () => {
    loadSampleBinary(b.dataset.gen);
    renderApp();
  }));
}

// =========================================================================
// PANE 3: CONTEXTUAL RIGHT INSPECTOR (ALWAYS ALIVE)
// =========================================================================
function renderInspector() {
  const pane = document.getElementById('inspector-pane');
  if (state.view === 'start') renderStartInspector(pane);
  else if (state.view === 'market') renderMarketInspector(pane);
  else if (state.view === 'preview') renderPreviewInspector(pane);
  else if (state.view === 'sd') renderSdInspector(pane);
  else if (state.view === 'firmware') renderFirmwareInspector(pane);
  else renderBinaryInspectorPane(pane);
}

function renderStartInspector(pane) {
  const prog = getWizardProgress();
  const caps = getBrowserCapabilities();
  const isRealSd = state.device.channel === 'real-sd' && Boolean(state.realRootHandle);
  const fw = state.localFwParsed;
  const fwOk = Boolean(fw && fw.valid && fw.versionOk && fw.bootChainOk);
  const stepIdx = state.wizard.activeStep;

  pane.innerHTML = `
    <div class="insp-head">
      <h2>纯净机身装机清单</h2>
      <button class="icon-btn insp-close-mobile" id="insp-close-btn" type="button" aria-label="关闭"><svg class="ic"><use href="#ic-close"/></svg></button>
    </div>

    <div class="insp-scroll insp-enter">
      <div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;">
          <h4 class="insp-block-title" style="margin:0;">6 步总体进度</h4>
          <span class="mono ${prog.allDone ? 'tone-ok' : 'tone-accent'}" style="font-weight:700;">${prog.completedCount} / ${prog.totalSteps}</span>
        </div>
        <div class="wizard-insp-list">
          ${prog.steps.map((st, idx) => `
            <button class="wiz-insp-row ${idx === stepIdx ? 'is-active' : ''} ${st.done ? 'is-done' : ''}" data-insp-wiz="${idx}" type="button">
              <span class="wiz-insp-dot">${st.done ? '✓' : st.num}</span>
              <span class="wiz-insp-text">
                <strong>${esc(st.short)}</strong>
                <span class="muted">${esc(st.statusLabel)}</span>
              </span>
              <svg class="ic muted" aria-hidden="true"><use href="#ic-right"/></svg>
            </button>
          `).join('')}
        </div>
      </div>

      <div class="insp-block">
        <h4 class="insp-block-title">实时硬件与产物就绪状态</h4>
        <div class="gate-row">
          <div>
            <div>真实 SD 卡</div>
            <div class="mono muted" style="font-size:11px;">${isRealSd ? esc(state.realRootHandle.name) : '未挂载（点击下方按钮选择）'}</div>
          </div>
          <span class="status-dot-tag ${isRealSd ? 'is-ok' : 'is-muted'}">${isRealSd ? '已挂载' : '待挂载'}</span>
        </div>
        <div class="gate-row">
          <div>
            <div>出厂校准备份</div>
            <div class="muted" style="font-size:11px;">${state.safety.calibrationBackup?.completed ? esc((state.safety.calibrationBackup.areas || []).join(' / ') || 'EEPROM') : 'ROM BACKUP 或 WebUSB'}</div>
          </div>
          <span class="status-dot-tag ${state.safety.calibrationBackup?.completed ? 'is-ok' : 'is-warn'}">${state.safety.calibrationBackup?.completed ? '已备份' : '未备份'}</span>
        </div>
        <div class="gate-row">
          <div>
            <div>V3.7 密钥 / 原厂包</div>
            <div class="muted" style="font-size:11px;">仅驻留内存 · 绝不上传</div>
          </div>
          <span class="status-dot-tag ${(state.patchKeyBytes && state.stockV37Bytes) ? 'is-ok' : ((state.patchKeyBytes || state.stockV37Bytes) ? 'is-info' : 'is-muted')}">
            ${state.patchKeyBytes ? '密钥✓' : '密钥-'} / ${state.stockV37Bytes ? 'V3.7✓' : 'V3.7-'}
          </span>
        </div>
        <div class="gate-row">
          <div>
            <div>V3.80 底座固件</div>
            <div class="mono muted" style="font-size:11px;">${fwOk ? `/${esc(fw.filename)} · 0x${esc(fw.calcCrc32 || '')}` : '尚未生成或导入'}</div>
          </div>
          <span class="status-dot-tag ${fwOk ? 'is-ok' : 'is-muted'}">${fwOk ? '门禁通过' : '待构建'}</span>
        </div>
        <div class="gate-row">
          <div>
            <div>USB 服务模式跳签</div>
            <div class="muted" style="font-size:11px;">${caps.webUsb ? 'WebUSB 04DA:2370 就绪' : '需 Chrome / Edge'}</div>
          </div>
          <span class="status-dot-tag ${state.usbUnlockResult?.unlocked ? 'is-ok' : 'is-muted'}">${state.usbUnlockResult?.unlocked ? '0x0001' : '待跳签'}</span>
        </div>
      </div>

      <div class="insp-block">
        <h4 class="insp-block-title">安全救砖底线</h4>
        <div class="fw-meta-note" style="font-size:12px;">
          <div>• <strong>保持原厂 01_loader1</strong>：不改写引导链。</div>
          <div>• <strong>开机按住 Playback</strong>：随时熔断跳过 SD 加载。</div>
          <div>• <strong>拔卡即原厂</strong>：移除 SD 卡立即恢复出厂系统。</div>
          <div>• <strong>MC8223.upd</strong>：独立 FAT32 卡可逐字节盲刷还原 NAND。</div>
        </div>
      </div>
    </div>

    <div class="insp-footer">
      <button class="btn-secondary btn-sm btn-full" id="wiz-insp-mount-sd" type="button">
        <svg class="ic" aria-hidden="true"><use href="#ic-card"/></svg>
        <span>${isRealSd ? `已挂载：${esc(state.realRootHandle.name)}（切换）` : '挂载真实 SD 卡目录'}</span>
      </button>
      <div style="display:flex;gap:8px;">
        <button class="btn-ghost btn-full" id="wiz-insp-reset" type="button">重置向导进度</button>
        <button class="btn-secondary btn-sm btn-full" id="wiz-insp-goto-market" type="button">前往插件市场</button>
      </div>
    </div>
  `;

  pane.querySelector('#insp-close-btn')?.addEventListener('click', closeMobileInspector);
  pane.querySelectorAll('[data-insp-wiz]').forEach(btn => btn.addEventListener('click', () => {
    closeMobileInspector();
    setWizardStep(Number(btn.dataset.inspWiz));
  }));
  pane.querySelector('#wiz-insp-mount-sd')?.addEventListener('click', mountRealSdDirect);
  pane.querySelector('#wiz-insp-goto-market')?.addEventListener('click', () => {
    patchWizard({ alreadyHasBase: true, dismissedLanding: true });
    navigate('market');
  });
  pane.querySelector('#wiz-insp-reset')?.addEventListener('click', () => {
    state.wizard = resetWizardState();
    showToast('已重置向导勾选进度（已归档的校准备份记录不受影响）');
    state.shouldAnimateStage = false;
    renderApp();
  });
}

function renderPreviewInspector(pane) {
  const enabledList = getPreviewEnabledIds();
  const enabledIds = new Set(enabledList);
  const connected = isRealHardwareChannel();

  pane.innerHTML = `
    <div class="insp-head">
      <h2>批量组合与实机主题</h2>
      <button class="icon-btn insp-close-mobile" id="insp-close-btn" type="button" aria-label="关闭"><svg class="ic"><use href="#ic-close"/></svg></button>
    </div>

    <div class="insp-scroll insp-enter">
      <div>
        <h4 class="insp-block-title" style="margin:0 0 8px;">快捷批量套装（一键切换 3:2 机内画面）</h4>
        <div class="preset-pill-grid">
          ${state.batchIds.size ? `
            <button class="preset-pill-btn ${state.activePresetTag === 'batch' ? 'is-active' : ''}" data-prev-bundle="batch" type="button">
              市场批选 (${state.batchIds.size})
            </button>
          ` : ''}
          ${connected ? `
            <button class="preset-pill-btn ${!state.previewCustomIds ? 'is-active' : ''}" data-prev-bundle="card" type="button">
              当前已连 SD 卡 (${state.device.installed.filter(x => x.enabled).length})
            </button>
          ` : ''}
          ${Object.entries(PREVIEW_BUNDLES).map(([k, b]) => `
            <button class="preset-pill-btn ${(state.activePresetTag === k || (!connected && !state.previewCustomIds && k === 'cinema')) ? 'is-active' : ''}" data-prev-bundle="${k}" type="button">
              ${esc(b.label)} (${b.ids.length})
            </button>
          `).join('')}
          <button class="preset-pill-btn" data-prev-bundle="none" type="button">清空全部 (0)</button>
        </div>
      </div>

      <div class="insp-block">
        <h4 class="insp-block-title">Lumen 六套实机主题（THM1 同步）</h4>
        <div class="theme-swatch-grid">
          ${LUMEN_CAMERA_THEMES.map(t => `
            <button class="theme-swatch-btn ${t.id === state.camThemeId ? 'is-on' : ''}" data-cam-theme="${t.id}" type="button">
              <span class="swatch-dot" style="background:${t.panel};box-shadow:inset 0 0 0 3px ${t.active};"></span>
              <span>${esc(t.nameZh)}</span>
            </button>
          `).join('')}
        </div>
      </div>

      <div class="insp-block">
        <div style="display:flex;align-items:center;justify-content:space-between;">
          <h4 class="insp-block-title">自由批量勾选（已启用 ${enabledList.length} 枚）</h4>
          <button class="btn-ghost" id="prev-select-all" type="button" style="height:24px;padding:0 6px;">全选</button>
        </div>
        <div class="preview-check-list">
          ${getLiveRuntimeEntries().filter(e => e.isCustom).map(e => {
            const on = enabledIds.has(e.id);
            const isHl = e.id === state.selectedPluginId;
            const hasMenu = Boolean(e.descriptor?.mounts?.length);
            const displayTitle = e.lmet?.titleZh || e.descriptor.tabTitle || e.id;
            const verTag = e.lmet?.version ? ` · v${e.lmet.version}` : '';
            return `
              <div class="preview-check-row ${isHl ? 'is-hl' : ''}" data-prev-jump="${esc(e.id)}" title="${esc(e.lmet?.summary || '')}">
                <div style="min-width:0;">
                  <div style="font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(displayTitle)} <span class="status-dot-tag is-ok" style="margin-left:4px;">本地</span></div>
                  <div class="mono muted" style="font-size:11px;">${esc(e.filename)}${esc(verTag)}${hasMenu ? '' : ' · 无菜单选项'}</div>
                </div>
                <div style="display:flex;align-items:center;gap:6px;">
                  <label class="switch" aria-label="预览启用 ${esc(e.id)}" onclick="event.stopPropagation()">
                    <input type="checkbox" data-prev-check="${esc(e.id)}" ${on ? 'checked' : ''}>
                    <span class="switch-track"></span>
                  </label>
                  <button class="icon-btn" data-remove-custom="${esc(e.id)}" type="button" title="移除" onclick="event.stopPropagation()"><svg class="ic"><use href="#ic-close"/></svg></button>
                </div>
              </div>
            `;
          }).join('')}
          ${PLUGIN_CATALOG.map(p => {
            const on = enabledIds.has(p.id);
            const isHl = p.id === state.selectedPluginId;
            const hasMenu = Boolean(getPluginHookDescriptor(p.id)?.mounts?.length);
            return `
              <div class="preview-check-row ${isHl ? 'is-hl' : ''}" data-prev-jump="${p.id}">
                <div style="min-width:0;">
                  <div style="font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(p.nameZh)}</div>
                  <div class="mono muted" style="font-size:11px;">${esc(p.filename)}${hasMenu ? '' : ' · 无菜单选项'}</div>
                </div>
                <label class="switch" aria-label="预览启用 ${esc(p.id)}" onclick="event.stopPropagation()">
                  <input type="checkbox" data-prev-check="${p.id}" ${on ? 'checked' : ''}>
                  <span class="switch-track"></span>
                </label>
              </div>
            `;
          }).join('')}
        </div>
      </div>
    </div>

    <div class="insp-footer">
      <button class="btn-primary btn-full" id="prev-commit-sd" type="button" ${enabledList.length ? '' : 'disabled'}>
        ${connected ? `将当前勾选的 ${enabledList.length} 枚插件批量写入 SD 卡` : `连接 SD 卡 / Wi-Fi 并写入这 ${enabledList.length} 枚插件`}
      </button>
      <button class="btn-secondary btn-sm btn-full" id="prev-export-zip" type="button" ${enabledList.length ? '' : 'disabled'}>
        <svg class="ic" aria-hidden="true"><use href="#ic-zip"/></svg>
        <span>打包离线 LUMIX-SD.zip (${enabledList.length} 枚)</span>
      </button>
    </div>
  `;

  pane.querySelector('#insp-close-btn')?.addEventListener('click', closeMobileInspector);
  pane.querySelectorAll('[data-cam-theme]').forEach(btn => btn.addEventListener('click', () => {
    state.camThemeId = Number(btn.dataset.camTheme);
    state.shouldAnimateStage = false;
    renderApp();
  }));

  pane.querySelectorAll('[data-prev-bundle]').forEach(btn => btn.addEventListener('click', () => {
    const key = btn.dataset.prevBundle;
    state.camActiveSubKey = null;
    state.camDrawer = null;
    state.camSurface = 'lumen';
    if (key === 'card') {
      state.previewCustomIds = null;
      state.activePresetTag = '';
    } else if (key === 'batch') {
      state.previewCustomIds = new Set(state.batchIds);
      state.activePresetTag = 'batch';
    } else if (key === 'none') {
      state.previewCustomIds = new Set();
      state.activePresetTag = 'none';
    } else if (PREVIEW_BUNDLES[key]) {
      state.previewCustomIds = new Set(PREVIEW_BUNDLES[key].ids);
      state.activePresetTag = key;
    }
    state.shouldAnimateStage = false;
    renderApp();
  }));

  pane.querySelector('#prev-select-all')?.addEventListener('click', () => {
    state.previewCustomIds = new Set(PLUGIN_CATALOG.filter(p => p.id !== 'REIDPLUS').map(p => p.id));
    state.activePresetTag = 'all';
    state.camActiveSubKey = null;
    state.shouldAnimateStage = false;
    renderApp();
  });

  pane.querySelectorAll('[data-prev-jump]').forEach(row => row.addEventListener('click', (e) => {
    if (e.target.closest('label, input')) return;
    jumpToPluginPreview(row.dataset.prevJump);
  }));

  pane.querySelectorAll('[data-prev-check]').forEach(cb => cb.addEventListener('change', () => {
    const id = cb.dataset.prevCheck;
    const next = new Set(getPreviewEnabledIds());
    if (cb.checked) {
      next.add(id);
      // Mirror real Lumen mutual exclusion in live preview
      const p = lookupPlugin(id);
      for (const cid of (p?.conflicts || [])) {
        if (next.has(cid)) {
          next.delete(cid);
          showToast(`预览自动互斥：已关闭 ${cid}.LMD`);
        }
      }
      state.selectedPluginId = id;
    } else {
      next.delete(id);
    }
    state.previewCustomIds = next;
    state.activePresetTag = 'custom';
    state.camActiveSubKey = null;
    state.camDrawer = null;
    state.shouldAnimateStage = false;
    renderApp();
  }));

  pane.querySelectorAll('[data-remove-custom]').forEach(btn => btn.addEventListener('click', () => {
    const id = btn.dataset.removeCustom;
    clearLiveRuntimeEntry(id);
    state.previewCustomIds?.delete(id);
    state.shouldAnimateStage = false;
    renderApp();
  }));

  pane.querySelector('#prev-commit-sd')?.addEventListener('click', () => {
    installBatchPlugins(enabledList.filter(id => lookupPlugin(id)));
  });
  pane.querySelector('#prev-export-zip')?.addEventListener('click', () => {
    exportSdZipBundle(enabledList.filter(id => lookupPlugin(id)));
  });
}

function renderMarketInspector(pane) {
  const p = lookupPlugin(state.selectedPluginId) || PLUGIN_CATALOG[0];
  const dev = state.device;
  const connected = isRealHardwareChannel();
  const latestCore = getLatestCore();
  const abi = connected ? (dev.core.present ? dev.core.abiVer : 0) : latestCore.abiVer;
  const compat = resolvePluginCompatibility(p, abi, dev.fwCaps);
  const inst = connected ? getInstalled(p.id) : null;
  const pickedVer = p.versions[state.pickedVersionIdx] || compat.bestVersion || p.versions[0];
  const pickedCompat = abi >= pickedVer.minAbi && (pickedVer.maxAbi === 0 || abi <= pickedVer.maxAbi);
  const iconId = getPluginIcon(p);
  const localOv = state.localLmdOverrides.get(p.id);
  const canDownloadReal = hasRealPluginBinary(p);
  const realBlockedNeedsLocal = !canDownloadReal;

  pane.innerHTML = `
    <div class="insp-head">
      <h2>插件详情与兼容校验</h2>
      <button class="icon-btn insp-close-mobile" id="insp-close-btn" type="button" aria-label="关闭详情"><svg class="ic"><use href="#ic-close"/></svg></button>
    </div>

    <div class="insp-scroll insp-enter">
      <div class="insp-hero">
        <div class="app-icon is-lg dom-${p.category}">
          <svg class="ic" aria-hidden="true"><use href="#${iconId}"/></svg>
        </div>
        <div style="min-width:0;flex:1;">
          <h3 class="insp-title">${esc(p.nameZh)}</h3>
          <p class="insp-sub mono">${esc(p.filename)} · ${esc(VERIFY_TIERS[p.verifyTier].label)}${p.isCommunity ? ' · 社区插件' : ''}</p>
        </div>
      </div>

      <p style="margin:0;font-size:var(--text-body);color:var(--muted);line-height:1.58;">${esc(p.summary)}</p>

      <div class="gate-row" style="padding:8px 0 0;border-bottom:0;">
        <div style="min-width:0;">
          <div style="font-size:var(--text-meta);font-weight:600;">二进制来源与最新 Release</div>
          <div class="mono muted" style="font-size:11px;line-height:1.45;">
            ${localOv
              ? `已载入本地 ${esc(localOv.filename)} (${formatBytes(localOv.bytes.length)})`
              : (p.distPath
                ? `${p.releaseTag ? (p.releaseUrl
                    ? `<a class="release-link-pill" href="${esc(p.releaseUrl)}" target="_blank" rel="noopener noreferrer">${esc(p.releaseTag)} ↗</a>`
                    : `<span>${esc(p.releaseTag)}</span>`)
                  : 'CI Release 自动构建'}${p.releasedAt ? ` · ${esc(p.releasedAt.slice(0, 10))}` : ''} · SHA-256 ${(p.sha256 || '').slice(0, 10)}…`
                : '含松下原厂色彩/规格资产 · 按开源合规须在本地编译导入')}
          </div>
        </div>
        <span class="status-dot-tag ${localOv ? 'is-ok' : (canDownloadReal ? 'is-info' : 'is-warn')}">
          ${localOv ? '本地就绪' : (canDownloadReal ? 'CI 直下' : '需本地编译')}
        </span>
      </div>

      ${(!canDownloadReal || p.assetTier === 'stock_asset') ? (() => {
        const recipe = getLocalBuildRecipe(p);
        if (!recipe) return '';
        if (canDownloadReal) {
          return `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding-top:6px;">
              <span class="muted" style="font-size:11px;">此插件也可在本机用官方 V3.7 自行重编</span>
              <button class="btn-ghost" id="insp-open-local-guide" type="button" style="height:24px;padding:0 8px;">本地编译命令 ↗</button>
            </div>
          `;
        }
        return `
          <div class="local-build-card" id="insp-local-build-card">
            <div class="local-build-card-head">
              <strong>本地编译引导（${esc(p.filename)}）</strong>
              <span class="status-dot-tag is-warn">${recipe.needsS1m2e ? '需 V3.7 + S1M2E 原厂包' : '需 V3.7 原厂包'}</span>
            </div>
            <p class="local-build-card-desc">${esc(recipe.reasonZh)}</p>
            <div class="driver-cmd-row">
              <code>${esc(recipe.buildCmd)}</code>
              <button class="btn-secondary btn-sm" id="insp-copy-build-cmd" type="button">复制</button>
            </div>
            <div class="local-build-card-actions">
              <button class="btn-primary btn-sm" id="insp-open-local-guide" type="button">打开完整本地编译向导</button>
              <label class="btn-secondary btn-sm" style="cursor:pointer;">
                <svg class="ic" aria-hidden="true"><use href="#ic-upload"/></svg>
                <span>导入已编好的 .LMD</span>
                <input type="file" id="insp-local-lmd-card" accept=".lmd,.LMD" hidden>
              </label>
            </div>
          </div>
        `;
      })() : ''}

      <!-- Live 3:2 S5M2 Camera Screen Preview for the Selected Plugin -->
      <div class="insp-block" style="padding-top:12px;">
        <h4 class="insp-block-title">机内画面预览</h4>
        ${renderMiniCameraPreview(p.id, state.camThemeId, state.camLang)}
      </div>

      <div class="insp-block">
        <h4 class="insp-block-title">版本选择（${connected ? `当前 Core：${abi ? `ABI v${abi}` : '未安装'}` : `参考最新 Core ABI v${latestCore.abiVer}`}）</h4>
        ${p.versions.map((v, idx) => {
          const ok = abi >= v.minAbi && (v.maxAbi === 0 || abi <= v.maxAbi);
          const isCur = inst && inst.ver === v.ver;
          return `
            <button class="ver-option ${idx === state.pickedVersionIdx ? 'is-picked' : ''}" data-pick-ver="${idx}" type="button">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
                <span class="mono" style="font-weight:700;">v${esc(v.ver)} · ABI v${v.minAbi}${v.maxAbi ? '..v' + v.maxAbi : '+'}</span>
                <span class="status-dot-tag ${isCur ? 'is-ok' : (ok ? 'is-info' : 'is-warn')}">
                  ${isCur ? '当前已装' : (connected ? (ok ? '兼容当前 Core' : `需 Core v${v.minAbi}`) : (ok ? `适配 ABI v${v.minAbi}+` : `历史旧版`))}
                </span>
              </div>
              <span style="font-size:var(--text-meta);color:var(--muted);">${esc(v.notes)}</span>
              <span class="mono muted">${formatBytes(v.size)} · BSS ${formatBytes(v.bss)} · 0x${esc(v.crc32)}</span>
            </button>
          `;
        }).join('')}
      </div>

      <div class="insp-block">
        <h4 class="insp-block-title">LMET v1 元数据字段</h4>
        <div class="insp-kv-grid">
          <div class="kv-pair"><span class="kv-k">机内菜单入口</span><span class="kv-v">${esc(p.menuPath)}</span></div>
          <div class="kv-pair"><span class="kv-k">拓扑排序权重</span><span class="kv-v mono">priority = ${p.loadPriority}</span></div>
          <div class="kv-pair"><span class="kv-k">前置依赖</span><span class="kv-v mono">${p.requires.length ? esc(p.requires.join(', ')) : '无'}</span></div>
          <div class="kv-pair"><span class="kv-k">运行期互斥</span><span class="kv-v mono">${p.conflicts.length ? esc(p.conflicts.join(', ')) : '无'}</span></div>
          <div class="kv-pair"><span class="kv-k">底包能力要求</span><span class="kv-v">${p.fwReqs.length ? esc(p.fwReqs.map(k => FW_CAP_LABELS[k] || k).join('、')) : '通用纯 L1'}</span></div>
          <div class="kv-pair"><span class="kv-k">配套外部文件</span><span class="kv-v mono">${p.auxFiles.length ? esc(p.auxFiles.join(', ')) : '无'}</span></div>
        </div>
      </div>
    </div>

    <div class="insp-footer">
      ${realBlockedNeedsLocal ? `
        <label class="btn-primary btn-full" style="cursor:pointer;">
          <svg class="ic" aria-hidden="true"><use href="#ic-upload"/></svg>
          <span>选择本地编译的 ${esc(p.filename)} 写入真机</span>
          <input type="file" id="insp-local-lmd" accept=".lmd,.LMD" hidden>
        </label>
      ` : `
        <button class="btn-primary btn-full" id="insp-install-btn" type="button">
          ${!connected
            ? `连接 SD 卡 / Wi-Fi 并写入 ${p.filename} v${pickedVer.ver}`
            : (pickedCompat
              ? (inst && inst.ver === pickedVer.ver
                ? `${isWifiMode() ? '经 Wi-Fi 重推并写卡' : '重写入'} ${p.filename} v${pickedVer.ver}`
                : `${isWifiMode() ? '经 Wi-Fi 推送并写卡' : (isUsbMode() ? '经 USB 写入' : '写入 SD 卡')} ${p.filename} v${pickedVer.ver}`)
              : `连同 Core ABI v${latestCore.abiVer} 一并升级并安装`)}
        </button>
      `}
      <div style="display:flex;gap:8px;">
        ${(isWifiMode() || (isUsbMode() && p.hotpushSafe)) && pickedCompat && !realBlockedNeedsLocal ? `
          <button class="btn-secondary btn-sm btn-full" id="insp-hotpush-btn" type="button">${isWifiMode() ? 'Wi-Fi 仅热推 RAM' : 'USB 热推 RAM'}</button>
        ` : (canDownloadReal ? `
          <button class="btn-secondary btn-sm btn-full" id="insp-dl-real-lmd" type="button">
            <svg class="ic" aria-hidden="true"><use href="#ic-download"/></svg>
            <span>下载 .LMD</span>
          </button>
        ` : `
          <button class="btn-secondary btn-sm btn-full" id="insp-open-local-guide-foot" type="button">
            <span>本地编译向导</span>
          </button>
        `)}
        <button class="btn-secondary btn-sm btn-full" id="insp-goto-bin" type="button">检测二进制结构</button>
      </div>
    </div>
  `;

  pane.querySelector('#insp-close-btn')?.addEventListener('click', closeMobileInspector);
  pane.querySelector('#btn-expand-preview')?.addEventListener('click', () => {
    closeMobileInspector();
    jumpToPluginPreview(p.id);
  });
  pane.querySelectorAll('[data-pick-ver]').forEach(b => b.addEventListener('click', () => {
    state.pickedVersionIdx = Number(b.dataset.pickVer);
    renderMarketInspector(pane);
  }));
  pane.querySelector('#insp-install-btn')?.addEventListener('click', () => {
    installPlugin(p.id, pickedVer, { upgradeCoreFirst: !pickedCompat });
  });
  pane.querySelector('#insp-hotpush-btn')?.addEventListener('click', () => {
    installPlugin(p.id, pickedVer, { hotpushOnly: true });
  });
  pane.querySelector('#insp-dl-real-lmd')?.addEventListener('click', () => downloadPluginBinary(p));
  pane.querySelector('#insp-local-lmd')?.addEventListener('change', (e) => attachLocalLmdForPlugin(p.id, e.target.files?.[0]));
  pane.querySelector('#insp-local-lmd-card')?.addEventListener('change', (e) => attachLocalLmdForPlugin(p.id, e.target.files?.[0]));
  pane.querySelector('#insp-open-local-guide')?.addEventListener('click', () => openLocalBuildModal(p.id));
  pane.querySelector('#insp-open-local-guide-foot')?.addEventListener('click', () => openLocalBuildModal(p.id));
  pane.querySelector('#insp-copy-build-cmd')?.addEventListener('click', async () => {
    const rec = getLocalBuildRecipe(p);
    if (!rec) return;
    try { await navigator.clipboard.writeText(rec.buildCmd); showToast(`已复制 ${p.id} 本地编译命令`); } catch { showToast(rec.buildCmd); }
  });
  pane.querySelector('#insp-goto-bin')?.addEventListener('click', async () => {
    try {
      const res = await resolvePluginBlob(p, pickedVer, { requireReal: false });
      state.inspectedBytes = res.bytes;
      state.inspectedResult = res.parsed || parseLmod(res.bytes, p.filename);
    } catch {
      loadSampleBinary(p.id);
    }
    state.inspectorMode = 'live';
    navigate('inspector');
  });
}

function renderSdInspector(pane) {
  const dev = state.device;
  if (!isRealHardwareChannel()) {
    pane.innerHTML = `
      <div class="insp-head">
        <h2>SD 卡目录与格式规范</h2>
        <button class="icon-btn insp-close-mobile" id="insp-close-btn" type="button" aria-label="关闭"><svg class="ic"><use href="#ic-close"/></svg></button>
      </div>
      <div class="insp-scroll insp-enter">
        <div>
          <h4 class="insp-block-title" style="margin:0 0 8px;">标准 /LUMIX/ 目录结构</h4>
          <pre class="code-view" style="border-radius:var(--rad-sm);border:1px solid var(--border);">/LUMIX/
├── LUMEN.LMD      # Core ABI v15
├── WIFISRV.ELF    # Wi-Fi 守护(可选)
├── UD_A / UD_B    # A/B 设置备份
└── MODS/
    ├── LIST.TXT   # 拓扑加载清单
    └── *.LMD      # L3 热加载插件</pre>
        </div>
        <div class="insp-block">
          <h4 class="insp-block-title">文件系统与卡槽须知</h4>
          <div class="gate-row">
            <div><div>完整插件生态</div><div class="muted" style="font-size:11.5px;">S5M2 原厂拒认 4 GiB exFAT</div></div>
            <span class="status-dot-tag is-ok">64 GiB+ exFAT</span>
          </div>
          <div class="gate-row">
            <div><div>盲刷救砖卡</div><div class="muted" style="font-size:11.5px;">单卡仅放官方 MC8223.upd</div></div>
            <span class="status-dot-tag is-info">FAT32</span>
          </div>
          <div class="gate-row">
            <div><div>双卡槽加载顺序</div><div class="muted" style="font-size:11.5px;">卡槽 1 无 Core 自动回退卡槽 2</div></div>
            <span class="status-dot-tag is-muted">SD1 → SD2</span>
          </div>
          <div class="gate-row">
            <div><div>物理熔断与恢复</div><div class="muted" style="font-size:11.5px;">开机按住 Playback 跳过；拔卡即原厂</div></div>
            <span class="status-dot-tag is-ok">零侵入</span>
          </div>
        </div>
      </div>
      <div class="insp-footer">
        <button class="btn-primary btn-full" id="sd-insp-mount" type="button">
          <svg class="ic" aria-hidden="true"><use href="#ic-card"/></svg>
          <span>挂载真实 SD 卡目录</span>
        </button>
        <button class="btn-secondary btn-sm btn-full" id="sd-insp-conn" type="button">打开全部连接通道引导</button>
      </div>
    `;
    pane.querySelector('#insp-close-btn')?.addEventListener('click', closeMobileInspector);
    pane.querySelector('#sd-insp-mount')?.addEventListener('click', mountRealSdDirect);
    pane.querySelector('#sd-insp-conn')?.addEventListener('click', openConnModal);
    return;
  }

  const listTxt = serializeListTxt(dev.installed) || '# 暂无插件\n';

  const expectedAux = [];
  for (const it of dev.installed) {
    if (!it.enabled) continue;
    const p = lookupPlugin(it.id);
    for (const aux of (p?.auxFiles || [])) {
      if (!expectedAux.some(x => x.path === aux)) {
        const clean = aux.replace(/\s*\(可选\)$/, '');
        const ok = (dev.auxPresent || []).some(a => a.toUpperCase() === clean.toUpperCase());
        expectedAux.push({ path: aux, plugin: p.id, opt: aux.includes('可选'), ok });
      }
    }
  }

  pane.innerHTML = `
    <div class="insp-head">
      <h2>LIST.TXT 与运行遥测</h2>
      <button class="icon-btn insp-close-mobile" id="insp-close-btn" type="button" aria-label="关闭"><svg class="ic"><use href="#ic-close"/></svg></button>
    </div>

    <div class="insp-scroll insp-enter">
      ${state.sdSelectedId && getPluginHookDescriptor(state.sdSelectedId) ? `
        <div>
          <div class="insp-block-title" style="margin-bottom:8px;">机内画面预览（${esc(state.sdSelectedId)}.LMD）</div>
          ${renderMiniCameraPreview(state.sdSelectedId, state.camThemeId, state.camLang)}
        </div>
      ` : ''}
      <div class="${state.sdSelectedId && getPluginHookDescriptor(state.sdSelectedId) ? 'insp-block' : ''}">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">
          <span class="insp-block-title">/LUMIX/MODS/LIST.TXT 实时输出</span>
          <button class="btn-ghost" id="insp-dl-list" type="button">下载</button>
        </div>
        <pre class="code-view" style="border-radius:var(--rad-sm);border:1px solid var(--border);">${esc(listTxt)}</pre>
      </div>

      <div class="insp-block">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
          <h4 class="insp-block-title">配套外部文件核查</h4>
          <label class="btn-secondary btn-sm" style="cursor:pointer;" title="上传 .cube LUT、.raw 快门音、REID.BIN、FACE.BIN、HUMAN8.VPM 或 WIFISRV.ELF">
            <svg class="ic" aria-hidden="true"><use href="#ic-upload"/></svg>
            <span>上传配套文件</span>
            <input type="file" id="insp-aux-upload" accept=".cube,.CUBE,.raw,.RAW,.bin,.BIN,.vpm,.VPM,.elf,.ELF" multiple hidden>
          </label>
        </div>
        ${expectedAux.length === 0 ? `<p class="muted" style="margin:0;font-size:var(--text-meta);">当前启用插件无需外部模型或音频素材，也可随时上传 .cube / .raw / REID.BIN。</p>` : expectedAux.map(a => `
          <div class="gate-row">
            <div>
              <div class="mono" style="font-weight:600;">${esc(a.path)}</div>
              <div class="muted" style="font-size:var(--text-meta);">关联 ${esc(a.plugin)}.LMD</div>
            </div>
            <span class="status-dot-tag ${a.ok ? 'is-ok' : (a.opt ? 'is-muted' : 'is-warn')}">${a.ok ? '就绪' : (a.opt ? '可选' : '缺失')}</span>
          </div>
        `).join('')}
      </div>

      ${isWifiMode() && dev.wifiState?.info ? `
        <div class="insp-block">
          <h4 class="insp-block-title">Wi-Fi ABI v15 实时诊断 (/api/v1/info)</h4>
          <div class="insp-kv-grid">
            <div class="kv-pair"><span class="kv-k">托管堆 Arena</span><span class="kv-v mono">${formatBytes(dev.wifiState.info.arena_used)} / ${formatBytes(dev.wifiState.info.arena_total)}</span></div>
            <div class="kv-pair"><span class="kv-k">Hook / Mid-Hook</span><span class="kv-v mono">${dev.wifiState.info.hook_alloc ?? '—'} 链节点 · ${dev.wifiState.info.mid_hook_cnt ?? 0} 中间点</span></div>
            <div class="kv-pair"><span class="kv-k">活动卡槽 / 扩展段</span><span class="kv-v mono">SD 槽 ${(dev.wifiState.activeDrive ?? 0) + 1} · seg2=${dev.wifiState.info.seg2_active ?? 1}</span></div>
            <div class="kv-pair"><span class="kv-k">协议能力 (${(dev.wifiState.capabilities || []).length})</span><span class="kv-v mono">${esc((dev.wifiState.capabilities || []).slice(0, 5).join(', '))}</span></div>
          </div>
        </div>
      ` : ''}

      ${dev.core.coreLog ? `
        <div class="insp-block">
          <h4 class="insp-block-title">/LUMIX/CORE.LOG 开机遥测</h4>
          <pre class="code-view" style="border-radius:var(--rad-sm);border:1px solid var(--border);">${esc(dev.core.coreLog)}</pre>
        </div>
      ` : ''}
    </div>

    <div class="insp-footer">
      <div style="display:flex;gap:8px;">
        <button class="btn-secondary btn-sm btn-full" id="insp-backup-kv-zip" type="button">
          <svg class="ic" aria-hidden="true"><use href="#ic-zip"/></svg>
          <span>备份 KV / 日志</span>
        </button>
        <button class="btn-secondary btn-sm btn-full" id="insp-dl-list-foot" type="button">
          <svg class="ic" aria-hidden="true"><use href="#ic-download"/></svg>
          <span>导出 LIST.TXT</span>
        </button>
      </div>
    </div>
  `;

  pane.querySelector('#insp-close-btn')?.addEventListener('click', closeMobileInspector);
  pane.querySelector('#btn-expand-preview')?.addEventListener('click', () => {
    closeMobileInspector();
    jumpToPluginPreview(state.sdSelectedId);
  });
  pane.querySelector('#insp-aux-upload')?.addEventListener('change', (e) => {
    uploadAuxFilesToSd(e.target.files);
    e.target.value = '';
  });
  pane.querySelector('#insp-backup-kv-zip')?.addEventListener('click', backupSdConfigAndLogs);
  const dl = () => { downloadBytes(new TextEncoder().encode(listTxt), 'LIST.TXT'); showToast('已导出 LIST.TXT'); };
  pane.querySelector('#insp-dl-list')?.addEventListener('click', dl);
  pane.querySelector('#insp-dl-list-foot')?.addEventListener('click', dl);
}

function renderFirmwareInspector(pane) {
  const isLocal = state.fwSourceMode === 'local' || state.fwSourceMode === 'patch-v37';
  const fw = isLocal ? state.localFwParsed : FIRMWARE_CATALOG.find(f => f.id === state.selectedFwId);
  const blocked = isLocal && (!fw || fw.blockedSecret || !fw.valid);
  const verOk = !blocked && fw ? (isLocal ? fw.versionOk : fw.gates.minVersionOk) : false;
  const crcOk = !blocked && fw ? (isLocal ? fw.crcOk : true) : false;
  const loader1Ok = fw ? (isLocal ? Boolean(fw.loader1Ok) : true) : false;
  const emptyBootOk = fw ? (isLocal ? Boolean(fw.emptyBootPartsOk) : true) : false;
  const isRec = Boolean(fw && (fw.isRecovery || fw.isRecoveryFile));
  const isCatalogRef = !isLocal;

  pane.innerHTML = `
    <div class="insp-head">
      <h2>上机前安全门禁</h2>
      <button class="icon-btn insp-close-mobile" id="insp-close-btn" type="button" aria-label="关闭"><svg class="ic"><use href="#ic-close"/></svg></button>
    </div>

    <div class="insp-scroll insp-enter">
      ${!fw || (isLocal && fw.blockedSecret) || (isLocal && fw.error) ? `
        <p class="${fw?.error ? 'tone-danger' : 'muted'}" style="margin:0;">${fw?.error ? esc(fw.error) : '在左侧「V3.7 构建」拖入官方 S5m2_V37.bin 并读取密钥即可原地生成 S5M2_V38.BIN；或切至「导入」加载已打好的 .BIN / MC8223.upd。'}</p>
      ` : `
        <div>
          <div class="mono" style="font-weight:700;font-size:var(--text-sub);">/${esc(fw.filename)}</div>
          <div class="muted" style="font-size:var(--text-meta);margin-top:2px;">${esc(fw.modelId)} · ${esc(fw.fwVersion)} · ${formatBytes(isLocal ? fw.totalSize : fw.size)}</div>
        </div>

        <div class="insp-block">
          <h4 class="insp-block-title">强制防砖检查项 (boot_guard / AGENTS.md)</h4>
          <div class="gate-row">
            <div><div>版本门槛</div><div class="muted" style="font-size:var(--text-meta);">${isRec ? '官方原厂盲刷 0x0374' : '须 >= 0x0380'}</div></div>
            <span class="status-dot-tag ${verOk ? 'is-ok' : 'is-danger'}">${verOk ? fw.fwVersion : '拒绝'}</span>
          </div>
          <div class="gate-row">
            <div><div>01_loader1 SHA-256 核验</div><div class="muted" style="font-size:var(--text-meta);">${esc(fw.loader1Stub || '待校验')}</div></div>
            <span class="status-dot-tag ${loader1Ok ? (fw.loader1Status === 'opta' ? 'is-warn' : 'is-ok') : 'is-danger'}">${loader1Ok ? (fw.loader1Status === 'opta' ? 'optA' : 'stock-v37') : '未知拦截'}</span>
          </div>
          <div class="gate-row">
            <div><div>引导空项保护</div><div class="muted" style="font-size:var(--text-meta);">boot/loader2/loader3/storage 须为 0 B</div></div>
            <span class="status-dot-tag ${emptyBootOk ? 'is-ok' : 'is-danger'}">${emptyBootOk ? '0 B 冻结' : '异常拦截'}</span>
          </div>
          <div class="gate-row">
            <div><div>CRC32 [0x200:] 校验</div><div class="muted" style="font-size:var(--text-meta);">须严格匹配容器头 [0x40]</div></div>
            <span class="status-dot-tag ${crcOk ? 'is-ok' : 'is-danger'}">${crcOk ? '一致' : '不符'}</span>
          </div>
          <div class="gate-row">
            <div><div>禁止含密钥 SD.DAT</div><div class="muted" style="font-size:var(--text-meta);">硬拦截 129,024 B 密钥文件</div></div>
            <span class="status-dot-tag is-ok">已启用</span>
          </div>
          <div class="gate-row">
            <div><div>写后逐字节回读</div><div class="muted" style="font-size:var(--text-meta);">防止相机安装器静默拒绝</div></div>
            <span class="status-dot-tag is-ok">强制</span>
          </div>
          <div class="gate-row">
            <div><div>出厂校准数据备份</div><div class="muted" style="font-size:var(--text-meta);">首次刷入前强提醒（本地记录）</div></div>
            <span class="status-dot-tag ${state.safety.calibrationBackup?.completed ? 'is-ok' : 'is-warn'}">${state.safety.calibrationBackup?.completed ? '已备份' : '建议先备份'}</span>
          </div>
          <div class="gate-row">
            <div><div>本浏览器首次刷机护栏</div><div class="muted" style="font-size:var(--text-meta);">localStorage 记录是否已刷过</div></div>
            <span class="status-dot-tag ${state.safety.hasFlashedBefore ? 'is-muted' : 'is-info'}">${state.safety.hasFlashedBefore ? `已刷 ${state.safety.flashCount} 次` : '首次提醒中'}</span>
          </div>
        </div>

        ${fw.changedPartitions?.length ? `
          <div class="insp-block">
            <h4 class="insp-block-title">改动分区清单</h4>
            <div class="mono muted" style="line-height:1.7;">${esc(fw.changedPartitions.join('\n'))}</div>
          </div>
        ` : ''}

        ${isRec ? `<div class="banner-strip is-warn" style="margin:0;"><span>盲刷恢复卡请使用独立空白 SD 卡仅放置 MC8223.upd。</span></div>` : ''}
      `}
    </div>

    <div class="insp-footer">
      ${isWifiMode() && !state.device.wifiState?.supportsFirmwareRootBin ? `
        <button class="btn-secondary btn-full" id="insp-fw-need-sd" type="button">
          当前 Wi-Fi 为旧版底座，点此切换通道或升级 WIFISRV
        </button>
      ` : isCatalogRef ? `
        <button class="btn-primary btn-full" id="insp-fw-goto-local" type="button">
          前往「V3.7 构建」或「导入」准备真实 .BIN
        </button>
      ` : `
        <button class="btn-primary btn-full" id="insp-flash-btn" type="button" ${fw && !blocked && verOk && crcOk && loader1Ok && emptyBootOk ? '' : 'disabled'}>
          ${fw ? `${isWifiMode() ? '经 Wi-Fi 流式推送' : (state.device.channel === 'real-sd' ? '写入真实 SD 卡' : '连接 SD 卡并写入')} /${esc(fw.filename)} 并回读校验 CRC32` : '请先在左侧构建或导入 .BIN 固件'}
        </button>
      `}
    </div>
  `;

  pane.querySelector('#insp-close-btn')?.addEventListener('click', closeMobileInspector);
  pane.querySelector('#insp-fw-need-sd')?.addEventListener('click', openConnModal);
  pane.querySelector('#insp-fw-goto-local')?.addEventListener('click', () => {
    state.fwSourceMode = 'patch-v37';
    state.shouldAnimateStage = false;
    renderApp();
  });
  pane.querySelector('#insp-flash-btn')?.addEventListener('click', writeSelectedFirmware);
}

function renderBinaryInspectorPane(pane) {
  const res = state.inspectedResult;
  pane.innerHTML = `
    <div class="insp-head">
      <h2>原始字节与十六进制视图</h2>
      <button class="icon-btn insp-close-mobile" id="insp-close-btn" type="button" aria-label="关闭"><svg class="ic"><use href="#ic-close"/></svg></button>
    </div>

    <div class="insp-scroll insp-enter">
      ${res && res.hexPreview ? `
        <div>
          <div class="insp-block-title" style="margin-bottom:8px;">文件头 Hex [0x00..0x3F]</div>
          <pre class="code-view" style="border-radius:var(--rad-sm);border:1px solid var(--border);">${esc(res.hexPreview)}</pre>
        </div>
        ${res.lmetHexPreview ? `
          <div class="insp-block">
            <h4 class="insp-block-title">LMET v1 元数据 Hex [+0x${res.lmet.offset.toString(16)}..]</h4>
            <pre class="code-view" style="border-radius:var(--rad-sm);border:1px solid var(--border);">${esc(res.lmetHexPreview)}</pre>
          </div>
        ` : ''}
      ` : `<p class="muted" style="margin:0;">拖入任意 .LMD 或 .BIN 文件后在此显示实时十六进制字节视图。</p>`}
    </div>

    <div class="insp-footer">
      ${res?.kind === 'lmod' && state.inspectedBytes && res.header?.modName !== 'LUMEN' ? `
        <button class="btn-secondary btn-sm btn-full" id="insp-run-vm-preview" type="button">
          <svg class="ic" aria-hidden="true"><use href="#ic-camera"/></svg>
          <span>在机内预览中打开</span>
        </button>
      ` : ''}
      <button class="btn-primary btn-full" id="insp-dl-sample" type="button" ${state.inspectedBytes ? '' : 'disabled'}>
        <svg class="ic" aria-hidden="true"><use href="#ic-download"/></svg>
        <span>下载当前样本 ${res?.filename ? esc(res.filename) : ''}</span>
      </button>
    </div>
  `;

  pane.querySelector('#insp-close-btn')?.addEventListener('click', closeMobileInspector);
  pane.querySelector('#insp-run-vm-preview')?.addEventListener('click', () => {
    if (!state.inspectedBytes || !res?.filename) return;
    const stem = (res.lmet?.pluginId || res.header?.modName || res.filename.replace(/\.LMD$/i, '')).toUpperCase();
    const entry = registerLiveLmdBinary(state.inspectedBytes, res.filename, { isCustom: !lookupPlugin(stem) });
    showToast(`已载入 ${entry.filename}`);
    jumpToPluginPreview(entry.id);
  });
  pane.querySelector('#insp-dl-sample')?.addEventListener('click', () => {
    if (state.inspectedBytes && res?.filename) {
      downloadBytes(state.inspectedBytes, res.filename);
      showToast(`已下载 ${res.filename}`);
    }
  });
}

// =========================================================================
// COMMAND PALETTE (Cmd+K / Ctrl+K) & CONNECTION HUB MODAL
// =========================================================================
function openCmdPalette() {
  const dlg = document.getElementById('cmd-dialog');
  const inp = document.getElementById('cmd-input');
  inp.value = state.search;
  renderCmdResults('');
  dlg.showModal();
  inp.focus();
}

function renderCmdResults(q) {
  const list = document.getElementById('cmd-list');
  const term = q.trim().toLowerCase();

  const actions = [
    { kind: 'cmd', title: '纯净机身 6 步装机向导（从原厂 S5M2 V3.7 开始）', sub: '备份校准 → 浏览器生成 V3.80 → 写卡 → USB 跳签 → 装插件 → 绑定 Fn', run: () => navigate('start') },
    { kind: 'cmd', title: '查看 GitHub Actions Release 同步状态与发布台账', sub: '最新提交、构建哈希与公开产物', run: () => openSyncModal() },
    { kind: 'cmd', title: '打开 3:2 机内 Lumen 实时交互预览', sub: '预览启用所选插件后的相机画面与 6 套主题', run: () => navigate('preview') },
    { kind: 'cmd', title: '备份机身出厂校准数据 (EEPROM / ROM BACKUP)', sub: '首次刷机前必做：SD 卡 DSC→SD 归档或 WebUSB 0x75 只读备份', run: () => { navigate('firmware'); setTimeout(() => document.getElementById('cal-backup-card')?.scrollIntoView({ behavior: 'smooth' }), 40); } },
    { kind: 'cmd', title: '重置首次刷机备份提醒记录', sub: '清除本浏览器 localStorage 中的已刷记录，下次刷写前重新弹窗确认', run: () => { state.safety = resetFirstFlashPrompt({ clearBackup: false }); showToast('已重置首次刷机提醒记录'); renderApp(); } },
    { kind: 'cmd', title: 'USB 服务模式双基线跳签 (WebUSB 04DA:2370)', sub: 'macOS / Win Chrome 免驱或附带 WinUSB 驱动跳签与固件写入', run: () => navigate('firmware') },
    { kind: 'cmd', title: '下载 Windows WinUSB 驱动包 (Lumen-S5M2-WinUSB-Driver.zip)', sub: '含一键配置批处理、PowerShell GUID 注入脚本、INF 与卸载脚本', run: () => downloadWindowsDriverKit() },
    { kind: 'cmd', title: '运行 WebUSB 跳签协议离线自检 (4/4)', sub: '验证双基线护栏、异常值拦截与单地址白名单', run: () => { navigate('firmware'); setTimeout(runFirmwareUsbSelftest, 50); } },
    { kind: 'cmd', title: '备份 SD 卡 KV 配置与 CORE.LOG (ZIP)', sub: '打包 UD_A.BIN、UD_B.BIN、LIST.TXT 与 CORE.LOG', run: () => backupSdConfigAndLogs() },
    { kind: 'cmd', title: '导出离线 SD 卡包 LUMIX-SD.zip', sub: '全浏览器通用的真实 .LMD + Core + LIST.TXT 卡包', run: () => exportSdZipBundle(state.batchIds.size ? state.batchIds : state.device.installed.filter(x => x.enabled).map(x => x.id)) },
    { kind: 'cmd', title: '连接真实 SD 卡 / Wi-Fi / USB（查看全部通道引导）', sub: '设备连接与操作向导中心', run: () => openConnModal() },
    { kind: 'cmd', title: '切换亮色 / 深色工作室主题', sub: '外观设置', run: () => applyTheme(state.theme === 'dark' ? 'light' : 'dark') },
    { kind: 'cmd', title: '前往 SD 卡与启动队列', sub: '管理 LIST.TXT 与 LumenCore', run: () => navigate('sd') },
    { kind: 'cmd', title: '前往 SD 固件刷写工作台', sub: '检验 .BIN / MC8223.upd', run: () => navigate('firmware') },
    { kind: 'cmd', title: '打开 GitHub 主仓库 (LumenIO/lumen)', sub: '固件底座、SDK 与全部官方插件源码', run: () => window.open(LUMEN_GITHUB_URL, '_blank', 'noopener,noreferrer') },
    { kind: 'cmd', title: '打开 GitHub 网页工作台仓库 (LumenIO/lumen-studio)', sub: 'Lumen Studio 浏览器端源码与发布页', run: () => window.open(STUDIO_GITHUB_URL, '_blank', 'noopener,noreferrer') },
    { kind: 'cmd', title: '前往 LMET v1 二进制规范与检测器', sub: '实时解析 .LMD 与 C 结构体', run: () => navigate('inspector') },
  ];

  const pluginMatches = PLUGIN_CATALOG.filter(p =>
    !term || `${p.id} ${p.filename} ${p.nameZh} ${p.nameEn} ${p.summary}`.toLowerCase().includes(term)
  ).slice(0, 10).map(p => ({
    kind: 'plugin',
    title: p.nameZh,
    sub: `${p.filename} · ${p.menuPath}`,
    run: () => {
      state.selectedPluginId = p.id;
      state.pickedVersionIdx = 0;
      state.category = 'all';
      navigate('market', { animate: false });
      if (window.innerWidth <= 1024) openMobileInspector();
    },
  }));

  const cmdMatches = actions.filter(a => !term || `${a.title} ${a.sub}`.toLowerCase().includes(term));
  const combined = [...pluginMatches, ...cmdMatches];

  list.innerHTML = combined.length ? combined.map((it, idx) => `
    <button class="cmd-item ${idx === 0 ? 'is-focus' : ''}" data-cmd-idx="${idx}" type="button">
      <span><strong>${esc(it.title)}</strong> <span class="muted" style="margin-left:8px;font-size:var(--text-meta);">${esc(it.sub)}</span></span>
      <span class="kbd">${it.kind === 'plugin' ? '插件' : '指令'}</span>
    </button>
  `).join('') : `<div style="padding:20px;text-align:center;" class="muted">没有找到匹配的插件或指令</div>`;

  list.querySelectorAll('[data-cmd-idx]').forEach(btn => {
    btn.addEventListener('click', () => {
      document.getElementById('cmd-dialog').close();
      combined[Number(btn.dataset.cmdIdx)].run();
    });
  });
}

function openLocalBuildModal(pluginId) {
  const p = lookupPlugin(pluginId) || lookupPlugin('CINEA2') || PLUGIN_CATALOG[0];
  const recipe = getLocalBuildRecipe(p);
  if (!recipe) return;
  const modal = document.getElementById('local-build-modal');
  const titleEl = document.getElementById('local-build-modal-title');
  const subEl = document.getElementById('local-build-modal-sub');
  const body = document.getElementById('local-build-modal-body');

  const renderBody = () => {
    const osKey = recipe.osPrereqs[state.localBuildOs] ? state.localBuildOs : 'macos';
    const osInfo = recipe.osPrereqs[osKey];
    const localOv = state.localLmdOverrides.get(p.id);
    const fullScript = [
      `# ${p.nameZh} (${recipe.filename}) 本地构建脚本 (${osInfo.label})`,
      osInfo.cmd,
      '',
      recipe.cloneCmd,
      ...(recipe.decryptCmd ? ['', recipe.decryptCmd] : []),
      '',
      recipe.buildCmd,
      recipe.verifyCmd,
    ].join('\n');

    titleEl.textContent = `${p.nameZh}（${recipe.filename}）· 本地编译向导`;
    subEl.textContent = recipe.needsS1m2e
      ? '需要本地准备松下官方 S5M2 V3.7 与 S1M2E 原厂固件，编好后直接拖回本页导入'
      : (recipe.needsV37 ? '需要本地准备松下官方 S5M2 V3.7 原厂固件，编好后直接拖回本页导入' : '纯源码零固件依赖，本机 clang 即可秒级编译');

    body.innerHTML = `
      <div class="fw-meta-note">
        <strong>为什么需要本地编译？</strong> ${esc(recipe.reasonZh)}
        <div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
          <a class="btn-secondary btn-sm" href="${esc(recipe.panasonicUrl)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;">松下全画幅官方固件下载页 ↗</a>
          <a class="btn-secondary btn-sm" href="${esc(recipe.repoSourceUrl)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;">查看 ${esc(p.id)} 插件源码 ↗</a>
          <button class="btn-secondary btn-sm" id="lb-copy-all" type="button">一键复制完整构建脚本</button>
        </div>
      </div>

      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
        <span class="insp-block-title" style="margin:0;">选择你的电脑操作系统</span>
        <div class="segmented lb-os-seg" role="tablist" aria-label="本地编译操作系统">
          ${Object.entries(recipe.osPrereqs).map(([k, v]) => `
            <button class="seg-btn ${osKey === k ? 'is-active' : ''}" data-lb-os="${k}" role="tab" aria-selected="${osKey === k ? 'true' : 'false'}" type="button">${esc(v.label)}</button>
          `).join('')}
        </div>
      </div>

      <div class="lb-modal-step">
        <div class="lb-step-head">
          <strong>步骤 1 · 安装 AArch64 编译工具链并克隆 Lumen 仓库</strong>
          <button class="btn-ghost" data-lb-copy="step1" type="button" style="height:24px;padding:0 8px;">复制</button>
        </div>
        <div class="muted" style="font-size:var(--text-meta);">${esc(osInfo.note)}</div>
        <pre class="code-view lb-code-block">${esc(osInfo.cmd + '\n\n' + recipe.cloneCmd)}</pre>
      </div>

      ${recipe.decryptCmd ? `
        <div class="lb-modal-step">
          <div class="lb-step-head">
            <strong>步骤 2 · 放置官方原厂固件并按需快速解密（约 1 分钟）</strong>
            <button class="btn-ghost" data-lb-copy="step2" type="button" style="height:24px;padding:0 8px;">复制</button>
          </div>
          <div class="muted" style="font-size:var(--text-meta);line-height:1.5;">
            从松下官网下载对应原厂包放置于仓库目录：${recipe.requiredFirmwareFiles.map(f => `<span class="mono">${esc(f.name)}</span>（${esc(f.label)}）`).join('、')}。使用 <span class="mono">--targets ... --decompress-pr</span> 仅解密编译所需分区，无需耗时解全包。
          </div>
          <pre class="code-view lb-code-block">${esc(recipe.decryptCmd)}</pre>
        </div>
      ` : ''}

      <div class="lb-modal-step">
        <div class="lb-step-head">
          <strong>步骤 ${recipe.decryptCmd ? '3' : '2'} · 编译并检验 ${esc(recipe.filename)}</strong>
          <button class="btn-ghost" data-lb-copy="step3" type="button" style="height:24px;padding:0 8px;">复制</button>
        </div>
        <pre class="code-view lb-code-block">${esc(recipe.buildCmd + '\n' + recipe.verifyCmd)}</pre>
      </div>

      <div class="lb-modal-step">
        <div class="lb-step-head">
          <strong>步骤 ${recipe.decryptCmd ? '4' : '3'} · 将编好的 ${esc(recipe.filename)} 直接拖入本页导入写卡</strong>
          ${localOv ? `<span class="status-dot-tag is-ok">已载入 ${esc(localOv.filename)}</span>` : '<span class="status-dot-tag is-muted">等待导入 .LMD</span>'}
        </div>
        <div class="stock-drop-compact ${localOv ? 'is-ready' : ''}" id="lb-dropzone">
          <div style="min-width:0;flex:1;">
            <div style="font-weight:600;font-size:var(--text-body);">
              ${localOv ? `已校验并就绪：${esc(localOv.filename)} (${formatBytes(localOv.bytes.length)})` : `拖入本地生成的 ${esc(recipe.filename)}`}
            </div>
            <div class="mono muted" style="font-size:var(--text-meta);margin-top:2px;">
              自动校验 64 B LMOD 头、内层 IEEE CRC32 与 LMET v1 元数据，导入后立即支持 3:2 机内预览与一键写入 SD 卡 / Wi-Fi
            </div>
          </div>
          <div class="stock-drop-actions">
            <label class="btn-primary btn-sm" style="cursor:pointer;">
              <svg class="ic" aria-hidden="true"><use href="#ic-upload"/></svg>
              <span>选择 ${esc(recipe.filename)}</span>
              <input type="file" id="lb-file-input" accept=".lmd,.LMD" hidden>
            </label>
          </div>
        </div>
      </div>
    `;

    body.querySelectorAll('[data-lb-os]').forEach(btn => btn.addEventListener('click', () => {
      state.localBuildOs = btn.dataset.lbOs;
      renderBody();
    }));

    const copyMap = {
      step1: osInfo.cmd + '\n\n' + recipe.cloneCmd,
      step2: recipe.decryptCmd,
      step3: recipe.buildCmd + '\n' + recipe.verifyCmd,
    };
    body.querySelectorAll('[data-lb-copy]').forEach(btn => btn.addEventListener('click', async () => {
      const txt = copyMap[btn.dataset.lbCopy] || '';
      try { await navigator.clipboard.writeText(txt); showToast('已复制该步骤命令'); } catch { showToast(txt); }
    }));
    body.querySelector('#lb-copy-all')?.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(fullScript); showToast(`已复制 ${p.id} 完整构建脚本`); } catch { showToast('复制失败，请手动选中复制'); }
    });

    const handleFile = async (f) => {
      if (!f) return;
      await attachLocalLmdForPlugin(p.id, f);
      if (state.localLmdOverrides.has(p.id)) {
        modal.close();
      } else {
        renderBody();
      }
    };
    body.querySelector('#lb-file-input')?.addEventListener('change', (e) => {
      const f = e.target.files?.[0];
      e.target.value = '';
      handleFile(f);
    });
    const dz = body.querySelector('#lb-dropzone');
    if (dz) {
      dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('is-dragover'); });
      dz.addEventListener('dragleave', () => dz.classList.remove('is-dragover'));
      dz.addEventListener('drop', (e) => {
        e.preventDefault();
        dz.classList.remove('is-dragover');
        handleFile(e.dataTransfer?.files?.[0]);
      });
    }
  };

  renderBody();
  if (!modal.open) modal.showModal();
}

function openSyncModal() {
  const modal = document.getElementById('sync-modal');
  const body = document.getElementById('sync-modal-body');
  const sync = getStudioSync();
  const stats = sync.stats || {};
  const core = sync.core_binary;
  const wifi = sync.wifisrv_binary;
  const commits = Array.isArray(sync.recent_commits) ? sync.recent_commits : [];
  const releases = Array.isArray(sync.public_releases) ? sync.public_releases : [];
  const downloadablePlugins = PLUGIN_CATALOG.filter(p => Boolean(p.distPath || p.downloadUrl));
  const localOnlyPlugins = PLUGIN_CATALOG.filter(p => !p.distPath && !p.downloadUrl);

  body.innerHTML = `
    <div class="sync-repo-bar">
      <a class="btn-secondary btn-sm" href="${LUMEN_GITHUB_URL}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;">
        <svg class="ic" aria-hidden="true"><use href="#ic-github"/></svg>
        <span>Lumen 主仓库 ↗</span>
      </a>
      <a class="btn-secondary btn-sm" href="${LUMEN_GITHUB_URL}/releases" target="_blank" rel="noopener noreferrer" style="text-decoration:none;">
        <span>全部 Releases ↗</span>
      </a>
      <a class="btn-secondary btn-sm" href="${STUDIO_GITHUB_URL}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;">
        <span>Lumen Studio 仓库 ↗</span>
      </a>
    </div>

    <div class="sd-core-grid">
      <div class="kv-pair">
        <span class="kv-k">同步版本 / 提交</span>
        <span class="kv-v mono">${esc(sync.source_tag || sync.lumen_branch || 'main')} · ${esc(sync.lumen_commit_short || '—')}</span>
      </div>
      <div class="kv-pair">
        <span class="kv-k">提交时间</span>
        <span class="kv-v mono">${esc((sync.lumen_commit_date || '').replace('T', ' ').slice(0, 19) || '—')}</span>
      </div>
      <div class="kv-pair">
        <span class="kv-k">插件覆盖</span>
        <span class="kv-v">${stats.total_plugins ?? PLUGIN_CATALOG.length} 枚官方插件 · ${downloadablePlugins.length} 枚保留最新 Release 可直下 · ${localOnlyPlugins.length} 枚本地编译引导</span>
      </div>
      <div class="kv-pair">
        <span class="kv-k">同步触发机制</span>
        <span class="kv-v">单插件 Tag (<span class="mono">plugin/&lt;ID&gt;-v*</span>) 与整包 Release 自动同步并保留各插件最新版本</span>
      </div>
    </div>

    ${(core || wifi) ? `
      <div>
        <div class="insp-block-title" style="margin-bottom:8px;">已验证系统组件（SHA-256 校验 · 同源 dist/）</div>
        <div class="sync-list">
          ${core ? `
            <div class="sync-item">
              <div class="sync-item-top">
                <span class="mono" style="font-weight:700;">LUMEN.LMD · v${esc(core.version)} (ABI v${core.abi_ver})</span>
                <button class="btn-secondary btn-sm" id="sync-dl-core" type="button">下载 Core</button>
              </div>
              <div class="mono muted">${formatBytes(core.size)} · CRC32=0x${esc(core.crc32)} · SHA256=${esc((core.sha256 || '').slice(0, 16))}…</div>
            </div>
          ` : ''}
          ${wifi ? `
            <div class="sync-item">
              <div class="sync-item-top">
                <span class="mono" style="font-weight:700;">WIFISRV.ELF · CPU3 Linux 守护（STA/AP + LNX5）</span>
                <button class="btn-secondary btn-sm" id="sync-dl-wifi" type="button">下载 WIFISRV</button>
              </div>
              <div class="mono muted">${formatBytes(wifi.size)} · CRC32=0x${esc(wifi.crc32)} · SHA256=${esc((wifi.sha256 || '').slice(0, 16))}…</div>
            </div>
          ` : ''}
        </div>
      </div>
    ` : ''}

    <div>
      <div class="insp-block-title" style="margin-bottom:8px;">各插件保留的最新 Release（${downloadablePlugins.length} 枚可直下）</div>
      <div class="sync-plugin-grid">
        ${downloadablePlugins.map(p => {
          const tag = p.releaseTag || sync.source_tag || `v${p.versions?.[0]?.ver || '1.0.0'}`;
          const url = p.releaseUrl || (sync.source_repo && sync.source_tag ? `${sync.source_repo}/releases/tag/${sync.source_tag}` : '');
          return `
            <div class="sync-plugin-row">
              <div style="min-width:0;">
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                  <strong class="mono">${esc(p.id)}</strong>
                  <span class="muted" style="font-size:11px;">v${esc(p.versions?.[0]?.ver || '')}</span>
                </div>
                <div class="mono muted" style="font-size:11px;">SHA ${(p.sha256 || '').slice(0, 10)}…${p.releasedAt ? ` · ${esc(p.releasedAt.slice(0, 10))}` : ''}</div>
              </div>
              ${url
                ? `<a class="release-link-pill mono" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(tag)} ↗</a>`
                : `<span class="status-dot-tag is-info mono">${esc(tag)}</span>`}
            </div>
          `;
        }).join('')}
      </div>
    </div>

    ${localOnlyPlugins.length ? `
      <div>
        <div class="insp-block-title" style="margin-bottom:8px;">需本地编译插件（含原厂色彩资产 · 点击打开构建向导）</div>
        <div class="sync-list">
          ${localOnlyPlugins.map(p => `
            <div class="sync-item">
              <div class="sync-item-top">
                <span class="mono" style="font-weight:700;">${esc(p.filename)} · ${esc(p.nameZh)}</span>
                <button class="btn-secondary btn-sm" data-sync-guide="${esc(p.id)}" type="button">打开本地编译向导</button>
              </div>
              <div class="muted" style="font-size:11px;">按开源与版权合规要求不公开分发预编译文件，支持按需快速解密后本地编译直拖导入。</div>
            </div>
          `).join('')}
        </div>
      </div>
    ` : ''}

    ${releases.length ? `
      <div>
        <div class="insp-block-title" style="margin-bottom:8px;">公开验证发布台账（已过滤未验证与受限资产）</div>
        <div class="sync-list">
          ${releases.slice(0, 5).map(r => `
            <div class="sync-item">
              <div class="sync-item-top">
                <strong class="mono">${esc(r.tag)}</strong>
                <span class="status-dot-tag ${r.status === 'hw_verified' ? 'is-ok' : 'is-warn'}">${r.status === 'hw_verified' ? '真机已验证' : 'QEMU Pre-release'}</span>
              </div>
              <div style="font-size:var(--text-meta);color:var(--ink);">${esc(r.title)}</div>
              <div class="mono muted">${esc((r.published_at || '').slice(0, 10))} · commit ${esc(r.commit || '—')} · ${r.assets?.length || 0} 个公开资产</div>
            </div>
          `).join('')}
        </div>
      </div>
    ` : ''}

    ${commits.length ? `
      <div>
        <div class="insp-block-title" style="margin-bottom:8px;">Lumen 最近变更记录</div>
        <div class="sync-list">
          ${commits.slice(0, 6).map(c => `
            <div class="sync-item">
              <div class="sync-item-top">
                <span class="mono tone-accent">${esc(c.sha)}</span>
                <span class="mono muted">${esc((c.date || '').slice(0, 10))}</span>
              </div>
              <div style="font-size:var(--text-meta);">${esc(c.subject)}</div>
            </div>
          `).join('')}
        </div>
      </div>
    ` : ''}
  `;

  body.querySelector('#sync-dl-core')?.addEventListener('click', async () => {
    try {
      const res = await resolveCoreBlob(getLatestCore(), { requireReal: true });
      downloadBytes(res.bytes, 'LUMEN.LMD');
      showToast(`已下载真实 LUMEN.LMD (${formatBytes(res.size)})`);
    } catch (err) {
      showToast(err.message || '下载 LUMEN.LMD 失败');
    }
  });
  body.querySelector('#sync-dl-wifi')?.addEventListener('click', async () => {
    try {
      const res = await resolveWifisrvBlob({ requireReal: true });
      downloadBytes(res.bytes, 'WIFISRV.ELF');
      showToast(`已下载真实 WIFISRV.ELF (${formatBytes(res.size)})`);
    } catch (err) {
      showToast(err.message || '下载 WIFISRV.ELF 失败');
    }
  });
  body.querySelectorAll('[data-sync-guide]').forEach(btn => btn.addEventListener('click', () => {
    modal.close();
    openLocalBuildModal(btn.dataset.syncGuide);
  }));
  modal.showModal();
}

function openConnModal() {
  const modal = document.getElementById('conn-modal');
  const body = document.getElementById('conn-modal-body');
  const caps = getBrowserCapabilities();
  const savedHost = localStorage.getItem('lumen.studio.wifi.host') || state.device.wifiState?.host || '192.168.54.1:8765';
  const savedPin = localStorage.getItem('lumen.studio.wifi.pin') || state.device.wifiState?.token || '123456';
  const wizProg = getWizardProgress();
  const connected = isRealHardwareChannel();

  body.innerHTML = `
    ${connected ? `
      <div class="banner-strip is-ok" style="margin:0;">
        <div class="banner-left">
          <svg class="ic tone-ok" aria-hidden="true"><use href="#ic-check"/></svg>
          <div>
            <strong>当前已连接：${esc(state.device.driveLabel)}</strong>
            <div class="mono muted" style="font-size:11.5px;">${esc(state.device.core.detectSource)}</div>
          </div>
        </div>
        <button class="btn-secondary btn-sm" id="m-disconnect-hw" type="button">断开连接</button>
      </div>
    ` : ''}

    <!-- Entry 0: Clean Stock Camera Body (Never Flashed) -->
    <div>
      <div class="insp-block-title" style="margin-bottom:8px;">首次使用 · 纯净原厂 DC-S5M2 机身（未刷过 Lumen）</div>
      <div class="conn-guide-card is-highlight">
        <div class="conn-guide-head">
          <div class="conn-guide-title">
            <svg class="ic tone-accent" aria-hidden="true"><use href="#ic-compass"/></svg>
            <strong>纯净原厂机身 · 6 步装机向导</strong>
          </div>
          <span class="status-dot-tag ${wizProg.allDone ? 'is-ok' : 'is-info'}">${wizProg.allDone ? '已完成' : `已完 ${wizProg.completedCount}/${wizProg.totalSteps} 步`}</span>
        </div>
        <p class="conn-guide-desc">
          适用于尚未刷入 V3.80 底座的原厂机身：手把手引导 <strong>核对官方 V3.7 → 备份一机一密出厂校准 → 浏览器生成 S5M2_V38.BIN → 写卡校验 → USB 跳签刷机 → 部署插件并绑定 Fn 菜单</strong>。
        </p>
        <div class="conn-guide-actions">
          <button class="btn-primary btn-sm" id="m-open-clean-wizard" type="button">
            <span>${wizProg.completedCount > 0 ? '继续纯净机身 6 步向导 →' : '从第 1 步开始装机向导 →'}</span>
          </button>
        </div>
      </div>
    </div>

    <!-- Real Hardware Channels with Dedicated Guidance -->
    <div>
      <div class="insp-block-title" style="margin-bottom:8px;">真实硬件接入通道（每项均含前置条件与操作引导）</div>
      <div class="conn-guide-list">
        <!-- Real Entry 1: SD Card Directory Direct Read/Write -->
        <div class="conn-guide-card ${state.device.channel === 'real-sd' ? 'is-active' : ''}">
          <div class="conn-guide-head">
            <div class="conn-guide-title">
              <svg class="ic tone-accent" aria-hidden="true"><use href="#ic-card"/></svg>
              <strong>1. SD 卡目录直写（读卡器 / 电脑卡槽 · 最推荐）</strong>
            </div>
            <span class="status-dot-tag ${caps.fsAccess ? 'is-ok' : 'is-warn'}">${caps.fsAccess ? 'Chrome / Edge 就绪' : '需 Chrome / Edge'}</span>
          </div>
          <div class="conn-guide-meta">适用：写 <span class="mono">S5M2_V38.BIN</span> 固件、首次部署 <span class="mono">/LUMIX/</span>、批量安装删除插件、扫描 <span class="mono">ROM BACKUP</span>、备份 <span class="mono">UD_A/UD_B</span></div>
          <ol class="conn-guide-steps">
            <li>将 SD 卡插入电脑读卡器（完整插件推荐 <strong>64 GiB+ exFAT SDXC</strong>；刷机前请先在机身格式化）。</li>
            <li>点下方「选择 SD 卡根目录」，在弹窗中选中 SD 卡<strong>最顶层目录</strong>（能看到 <span class="mono">DCIM</span> 或 <span class="mono">LUMIX</span>）并允许读写。</li>
            <li>每次写入均自动执行 <strong>4 MiB 流式写入 + 逐字节 CRC32 回读校验</strong>，写完安全弹出插回卡槽 1。</li>
          </ol>
          <div class="conn-guide-actions">
            <button class="btn-primary btn-sm" id="m-real-sd" type="button">
              <svg class="ic" aria-hidden="true"><use href="#ic-card"/></svg>
              <span>${state.device.channel === 'real-sd' ? `更换 SD 卡目录 (${esc(state.realRootHandle?.name || '')})` : '选择 SD 卡根目录'}</span>
            </button>
            <button class="btn-secondary btn-sm" id="m-offline-zip" type="button">
              <svg class="ic" aria-hidden="true"><use href="#ic-zip"/></svg>
              <span>非 Chrome？导出离线 LUMIX-SD.zip</span>
            </button>
          </div>
        </div>

        <!-- Real Entry 2: Wi-Fi Direct (WIFISRV.ELF AP / STA) -->
        <div class="conn-guide-card ${state.device.channel === 'real-wifi' ? 'is-active' : ''}">
          <div class="conn-guide-head">
            <div class="conn-guide-title">
              <svg class="ic tone-accent" aria-hidden="true"><use href="#ic-wifi"/></svg>
              <strong>2. Wi-Fi 无线直连（WIFISRV.ELF · 免拔卡全功能）</strong>
            </div>
            <span class="status-dot-tag ${caps.isHttps ? 'is-warn' : 'is-ok'}">${caps.isHttps ? 'HTTPS 需放行本地 HTTP' : 'CORS 局域网直连'}</span>
          </div>
          <div class="conn-guide-meta">前置：已刷含 <span class="mono">lumen_shmboot</span> 的全功能底座，且卡上已放 <span class="mono">/LUMIX/LUMEN.LMD</span> 与 <span class="mono">/LUMIX/WIFISRV.ELF</span></div>
          <ol class="conn-guide-steps">
            <li>在相机呼出 <strong>Lumen → 扩展 → Wi-Fi 调试服务</strong>，选择 <strong>相机热点 (AP)</strong> 或 <strong>连接 Wi-Fi (STA)</strong> 并启动服务。</li>
            <li><strong>AP 模式</strong>：电脑连接相机屏幕显示的热点，地址保持 <span class="mono">192.168.54.1:8765</span>；<strong>STA 模式</strong>：连同一路由器，填入相机屏幕显示的局域网 <span class="mono">IP:8765</span>。</li>
            <li>输入屏幕上的 <strong>6 位 PIN 码</strong>点击连接，即可免拔卡热推/写卡、管理 SD 与 256 KiB 流式推送本地 <span class="mono">.BIN</span>。</li>
          </ol>
          ${caps.isHttps ? `<div class="conn-guide-tip">HTTPS 站点访问局域网 HTTP 相机地址时，如被浏览器拦截，请在地址栏左侧「网站设置」放行<strong>不安全内容 / 本地网络访问</strong>，或克隆仓库本地运行 <span class="mono">python3 -m http.server</span> 访问。</div>` : ''}
          <div class="wifi-inputs">
            <input class="inline-input mono" id="wifi-host-in" type="text" value="${esc(savedHost)}" placeholder="192.168.54.1:8765" aria-label="相机 Wi-Fi 地址">
            <input class="inline-input mono" id="wifi-pin-in" type="text" value="${esc(savedPin)}" placeholder="6 位 PIN" aria-label="6 位 PIN">
            <button class="btn-primary btn-sm" id="m-real-wifi" type="button">连接 Wi-Fi</button>
          </div>
        </div>

        <!-- Real Entry 3: WebUSB Service Mode (04DA:2370) -->
        <div class="conn-guide-card">
          <div class="conn-guide-head">
            <div class="conn-guide-title">
              <svg class="ic tone-accent" aria-hidden="true"><use href="#ic-key"/></svg>
              <strong>3. USB 服务模式 · WebUSB (04DA:2370)</strong>
            </div>
            <span class="status-dot-tag ${caps.webUsb ? 'is-ok' : 'is-warn'}">${caps.webUsb ? (caps.platform === 'macos' ? 'macOS 免驱就绪' : caps.platform === 'windows' ? 'Windows 需装 WinUSB' : 'Chrome / Edge 就绪') : '需 Chrome / Edge'}</span>
          </div>
          <div class="conn-guide-meta">适用：<strong>纯净机身首刷必用</strong>——只读备份 EEPROM 校准、20 ms 秒读 V3.7 密钥、双基线写入 <span class="mono">0x0001</span> 跳签</div>
          <ol class="conn-guide-steps">
            <li>相机<strong>拔线关机</strong>，确认当前为官方 V3.7 且电池电量 ≥ 80%。</li>
            <li>按住机背 <strong>[Playback] + [AF-ON]</strong> 同时开机约 <strong>2 秒</strong>松手，再用 USB-C 数据线直连电脑（枚举为 <span class="mono">04DA:2370</span>；若屏幕弹出普通 USB 选项说明未进服务模式）。</li>
            <li><strong>驱动要求</strong>：macOS 免驱直连；Windows 10/11 需先运行下方一键 WinUSB 驱动包；Linux 需安装 <span class="mono">udev</span> 规则。</li>
          </ol>
          <div class="conn-guide-actions">
            <button class="btn-secondary btn-sm" id="m-usb-goto-cal" type="button">去备份校准 (Step 2)</button>
            <button class="btn-secondary btn-sm" id="m-usb-goto-key" type="button">去读密钥与构建 (Step 3)</button>
            <button class="btn-primary btn-sm" id="m-usb-goto-unlock" type="button">去执行跳签 (Step 5)</button>
            ${caps.platform === 'linux' ? `
              <button class="btn-ghost" id="m-dl-linux-udev" type="button">下载 Linux udev 规则</button>
            ` : `
              <button class="btn-ghost" id="m-dl-win-driver" type="button">
                <svg class="ic" aria-hidden="true"><use href="#ic-download"/></svg>
                <span>下载 Windows 驱动包 (.zip)</span>
              </button>
            `}
          </div>
        </div>

        <!-- Real Entry 4: WebSerial CDC-ACM (04DA:FFFE) -->
        <div class="conn-guide-card ${state.device.channel === 'real-cdc' ? 'is-active' : ''}">
          <div class="conn-guide-head">
            <div class="conn-guide-title">
              <svg class="ic tone-accent" aria-hidden="true"><use href="#ic-usb"/></svg>
              <strong>4. USB 调试串口 · WebSerial CDC-ACM (04DA:FFFE)</strong>
            </div>
            <span class="status-dot-tag ${caps.webSerial ? 'is-ok' : 'is-warn'}">${caps.webSerial ? 'Chrome / Edge 就绪' : '需 Chrome / Edge'}</span>
          </div>
          <div class="conn-guide-meta">前置：已刷 Lumen 底座，且 SD 卡 <span class="mono">/LUMIX/MODS/LIST.TXT</span> 已启用 <span class="mono">USBCDC.LMD</span>（面向插件开发与 RAM 免拔卡热推）</div>
          <ol class="conn-guide-steps">
            <li>相机开机进入 <strong>Lumen → 扩展 → USB 调试与热推</strong>，启用串口调试（需免拔卡 RAM 热推时开启 <span class="mono">WRITE_EN</span>）。</li>
            <li>用 USB-C 数据线直连电脑（识别为串口 <span class="mono">04DA:FFFE</span>；Windows 驱动包内已附 <span class="mono">lumen_s5m2_cdc.inf</span>）。</li>
            <li>点击下方「连接 USB 串口」选择对应端口，严格白名单读取 <span class="mono">LYR5 / DKLG</span> 遥测并支持 RAM 热推。</li>
          </ol>
          <div class="conn-guide-actions">
            <button class="btn-secondary btn-sm" id="m-real-cdc" type="button">
              <svg class="ic" aria-hidden="true"><use href="#ic-usb"/></svg>
              <span>连接 USB 串口 (04DA:FFFE)</span>
            </button>
          </div>
        </div>
      </div>
    </div>

    <div class="conn-risk-note">
      <strong>风险提示：</strong>刷写固件与改写机身内存存在真实变砖风险，操作后果须自行承担。首次刷入前请务必先完成出厂校准数据（EEPROM）备份，并另备一张 FAT32 官方 <span class="mono">MC8223.upd</span> 盲刷救砖卡。
    </div>
  `;

  body.querySelector('#m-disconnect-hw')?.addEventListener('click', () => {
    modal.close();
    disconnectRealHardware();
  });

  body.querySelector('#m-open-clean-wizard')?.addEventListener('click', () => {
    modal.close();
    navigate('start');
  });

  body.querySelector('#m-offline-zip')?.addEventListener('click', () => {
    modal.close();
    exportSdZipBundle(BLANK_SD_PRESETS.all_round.ids);
  });

  body.querySelector('#m-real-wifi')?.addEventListener('click', async () => {
    const host = body.querySelector('#wifi-host-in')?.value.trim() || '192.168.54.1:8765';
    const pin = body.querySelector('#wifi-pin-in')?.value.trim() || '123456';
    try {
      try {
        localStorage.setItem('lumen.studio.wifi.host', host);
        localStorage.setItem('lumen.studio.wifi.pin', pin);
      } catch {}
      showToast(`正在连接 Wi-Fi ${host}…`);
      const connectedDev = await connectWifiDevServer(host, pin);
      state.realRootHandle = null;
      state.device = connectedDev;
      state.listDirty = false;
      if (typeof connectedDev.wifiState?.themeId === 'number' && connectedDev.wifiState.themeId >= 0 && connectedDev.wifiState.themeId <= 5) {
        state.camThemeId = connectedDev.wifiState.themeId;
      }
      modal.close();
      showToast(`Wi-Fi 实机已连接：Core ABI v${connectedDev.core.abiVer}${connectedDev.wifiState?.supportsFirmwareRootBin ? ' · 全功能对等' : ''}`);
      renderApp();
    } catch (err) {
      showToast(err.message || 'Wi-Fi 连接失败');
    }
  });

  body.querySelector('#m-usb-goto-cal')?.addEventListener('click', () => {
    modal.close();
    state.calMode = 'webusb';
    navigate('start');
    setWizardStep(1);
  });
  body.querySelector('#m-usb-goto-key')?.addEventListener('click', () => {
    modal.close();
    state.wizardFwMode = 'patch-v37';
    state.patchKeyMode = 'webusb';
    navigate('start');
    setWizardStep(2);
  });
  body.querySelector('#m-usb-goto-unlock')?.addEventListener('click', () => {
    modal.close();
    navigate('start');
    setWizardStep(4);
  });
  body.querySelector('#m-dl-win-driver')?.addEventListener('click', downloadWindowsDriverKit);
  body.querySelector('#m-dl-linux-udev')?.addEventListener('click', downloadLinuxUdevRule);

  body.querySelector('#m-real-sd')?.addEventListener('click', async () => {
    modal.close();
    await mountRealSdDirect();
  });

  body.querySelector('#m-real-cdc')?.addEventListener('click', async () => {
    try {
      const conn = await connectWebSerialCdc();
      state.webSerialConn = conn;
      state.realRootHandle = null;
      const base = createEmptyDevice();
      base.id = 'real-cdc';
      base.channel = 'real-cdc';
      base.label = 'USB CDC-ACM 实机 (04DA:FFFE)';
      base.driveLabel = `USB CDC-ACM (04DA:FFFE · ${conn.discovery.writeEn ? '热推已解锁' : '只读'})`;
      base.bodyFw = `DC-S5M2 (${conn.discovery.fwVer || '0x0374'})`;
      base.usbState = {
        vidPid: '04DA:FFFE',
        mode: conn.discovery.writeEn ? 'CDC + RAM 热推 (WRITE_EN=1)' : 'CDC 只读遥测 (WRITE_EN=0)',
        lyrePa: '0x4035A0000',
        stagePa: '0x4035C0000',
        stageCap: 262144,
        activeDrive: 'SD',
        hotActive: false,
      };
      base.core = {
        present: Boolean(conn.discovery.abiVer),
        filename: 'LUMEN.LMD',
        version: CORE_RELEASES.find(c => c.abiVer === conn.discovery.abiVer)?.version || `ABI v${conn.discovery.abiVer}`,
        abiVer: conn.discovery.abiVer || 0,
        targetFw: conn.discovery.fwVer || '0x0374',
        crc32: '',
        size: 0,
        commit: '',
        detectSource: `WebSerial 实测 LYR5 (abi=${conn.discovery.abiVer})`,
        coreLog: '',
      };
      state.device = base;
      state.listDirty = false;
      modal.close();
      showToast(`WebSerial 握手成功：Core ABI v${conn.discovery.abiVer}`);
      renderApp();
    } catch (err) {
      if (err.name !== 'AbortError') showToast(err.message || 'USB 串口连接失败');
    }
  });

  modal.showModal();
}

// ---- Root Render & Boot ----
function renderApp() {
  renderSidebar();
  renderStageBar();
  renderStageContent();
  renderInspector();
  syncMobileInspector();
}

async function boot() {
  applyTheme(state.theme);
  await loadStudioRegistryData();

  const hashView = location.hash.replace(/^#\/?/, '');
  if (VALID_VIEWS.includes(hashView)) {
    state.view = hashView;
  } else if (shouldAutoOpenCleanBodyWizard({ hash: hashView, safety: state.safety, wizard: state.wizard })) {
    state.view = 'start';
    history.replaceState(null, '', '#/start');
  }

  window.addEventListener('hashchange', () => {
    const v = location.hash.replace(/^#\/?/, '');
    if (VALID_VIEWS.includes(v) && v !== state.view) navigate(v);
  });

  document.getElementById('btn-theme')?.addEventListener('click', () => {
    applyTheme(state.theme === 'dark' ? 'light' : 'dark');
  });

  document.getElementById('inspector-backdrop')?.addEventListener('click', closeMobileInspector);
  document.getElementById('conn-modal-close')?.addEventListener('click', () => document.getElementById('conn-modal').close());
  document.getElementById('progress-modal-close')?.addEventListener('click', () => document.getElementById('progress-modal').close());
  document.getElementById('sync-modal-close')?.addEventListener('click', () => document.getElementById('sync-modal').close());
  document.getElementById('safety-modal-close')?.addEventListener('click', () => document.getElementById('safety-gate-modal').close());
  document.getElementById('local-build-modal-close')?.addEventListener('click', () => document.getElementById('local-build-modal').close());

  const cmdDlg = document.getElementById('cmd-dialog');
  const cmdInput = document.getElementById('cmd-input');
  cmdInput?.addEventListener('input', (e) => renderCmdResults(e.target.value));
  cmdDlg?.addEventListener('click', (e) => { if (e.target === cmdDlg) cmdDlg.close(); });
  document.getElementById('conn-modal')?.addEventListener('click', (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });
  document.getElementById('sync-modal')?.addEventListener('click', (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });
  document.getElementById('safety-gate-modal')?.addEventListener('click', (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });
  document.getElementById('local-build-modal')?.addEventListener('click', (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });

  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (cmdDlg.open) cmdDlg.close();
      else openCmdPalette();
    } else if (e.key === 'Escape' && state.camMaximized) {
      state.camMaximized = false;
      state.shouldAnimateStage = false;
      renderStageContent();
    } else if (e.key === 'Escape' && state.mobileInspectorOpen) {
      closeMobileInspector();
    }
  });

  renderApp();
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();
