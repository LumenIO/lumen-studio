#!/usr/bin/env node
/**
 * Generic Lumen L3 Plugin Menu/Hook Extractor (Zero Hardcoding).
 *
 * Executes every compiled AArch64 `.LMD` plugin binary in a directory inside
 * `LumenCoreVM` (../lumen_vm.js), capturing its genuine Lumen Core ABI v15
 * registrations (`osd_register_page`, `osd_mount`, `osd_register_hud`,
 * `osd_register_overlay`, `ps_mgr->register_style`, `service_register`,
 * `register_guarded_setting`, inline/BL/mid hooks) and invoking its real
 * `get_count()` + `get_item()` callbacks in both ZH & EN.
 *
 * Supports `--merge <existing_extracted_hooks.js>` so zero-firmware CI can
 * refresh all pure-source / system-service plugins + Core (`LUMEN.LMD`) while
 * preserving previously extracted snapshots for stock-asset plugins (`CINEA2`,
 * `LOGC3`, `REC_MGR`) and refreshing their LMET metadata from `--lumen-root`.
 *
 * Usage:
 *   node scripts/extract_lumen_hooks.mjs \
 *     --mods-dir /path/to/dist \
 *     [--merge extracted_hooks.js] \
 *     [--lumen-root /path/to/lumen] \
 *     [--rom-dir /path/to/dec_v37_full] \
 *     --out extracted_hooks.js
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { LumenCoreVM } from '../lumen_vm.js';
import { parseLmod } from '../binary_inspect.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_ROOT = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const out = {
    modsDir: '',
    extraModsDirs: [],
    romDir: '',
    mergeFile: '',
    lumenRoot: '',
    outFile: path.join(STUDIO_ROOT, 'extracted_hooks.js'),
  };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--mods-dir' && argv[i + 1]) out.modsDir = path.resolve(argv[++i]);
    else if (argv[i] === '--extra-mods-dir' && argv[i + 1]) out.extraModsDirs.push(path.resolve(argv[++i]));
    else if (argv[i] === '--rom-dir' && argv[i + 1]) out.romDir = path.resolve(argv[++i]);
    else if (argv[i] === '--merge' && argv[i + 1]) out.mergeFile = path.resolve(argv[++i]);
    else if (argv[i] === '--lumen-root' && argv[i + 1]) out.lumenRoot = path.resolve(argv[++i]);
    else if (argv[i] === '--out' && argv[i + 1]) out.outFile = path.resolve(argv[++i]);
  }
  return out;
}

function loadOptionalRomMaps(romDir) {
  if (!romDir || !fs.existsSync(romDir)) return [];
  const specs = [
    { file: '06_compress_pr_raw.bin', baseVa: 0x11CA36000n },
    { file: '07_postboot1_r.bin',     baseVa: 0x11EDB6000n },
    { file: '12_postboot1_r.bin',     baseVa: 0x120F96000n },
  ];
  const maps = [];
  for (const s of specs) {
    const fp = path.join(romDir, s.file);
    if (fs.existsSync(fp)) {
      const bytes = new Uint8Array(fs.readFileSync(fp));
      maps.push({ baseVa: s.baseVa, endVa: s.baseVa + BigInt(bytes.length), bytes });
    }
  }
  return maps;
}

function loadLumenMetaById(lumenRoot) {
  const map = new Map();
  if (!lumenRoot || !fs.existsSync(lumenRoot)) return map;
  const roots = [path.join(lumenRoot, 'plugins'), path.join(lumenRoot, 'mods', 'plugins')];
  for (const r of roots) {
    if (!fs.existsSync(r)) continue;
    for (const ent of fs.readdirSync(r, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      const mp = path.join(r, ent.name, 'meta.json');
      if (!fs.existsSync(mp)) continue;
      try {
        const meta = JSON.parse(fs.readFileSync(mp, 'utf-8'));
        if (meta.plugin_id) map.set(String(meta.plugin_id).toUpperCase(), meta);
      } catch {}
    }
  }
  return map;
}

function overlayMetaIntoPreserved(entry, meta) {
  if (!entry || !meta) return entry;
  const prevLmet = entry.lmet || {};
  entry.lmet = {
    ...prevLmet,
    pluginId: meta.plugin_id || prevLmet.pluginId || entry.id,
    role: meta.role || prevLmet.role || 'plugin',
    verifyTier: meta.verify_tier || prevLmet.verifyTier || 'experimental',
    category: meta.category || prevLmet.category || 'extensions',
    loadPriority: typeof meta.load_priority === 'number' ? meta.load_priority : (prevLmet.loadPriority ?? 40),
    version: meta.version || prevLmet.version || '1.0.0',
    coreAbiMin: typeof meta.core_abi_min === 'number' ? meta.core_abi_min : (prevLmet.coreAbiMin ?? 11),
    coreAbiMax: typeof meta.core_abi_max === 'number' ? meta.core_abi_max : (prevLmet.coreAbiMax ?? 0),
    targetFwVer: meta.target_fw_ver || prevLmet.targetFwVer || '0x0374',
    targetModels: Array.isArray(meta.target_models) ? meta.target_models : (prevLmet.targetModels || ['S5M2']),
    fwReqs: Array.isArray(meta.fw_reqs) ? meta.fw_reqs : (prevLmet.fwReqs || []),
    flags: {
      guardedSetting: Boolean(meta.guarded_setting),
      defaultOff: Boolean(meta.default_off),
      lockedIfDep: Boolean(meta.locked_if_dep),
      hotpushSafe: Boolean(meta.hotpush_safe),
    },
    titleZh: meta.title_zh || prevLmet.titleZh || entry.id,
    titleEn: meta.title_en || prevLmet.titleEn || entry.id,
    summary: meta.summary || prevLmet.summary || '',
    requires: Array.isArray(meta.requires) ? meta.requires : (prevLmet.requires || []),
    conflicts: Array.isArray(meta.conflicts) ? meta.conflicts : (prevLmet.conflicts || []),
    auxFiles: Array.isArray(meta.aux_files) ? meta.aux_files : (prevLmet.auxFiles || []),
    menuPath: meta.menu_path || prevLmet.menuPath || '',
  };
  return entry;
}

function compactRows(arr) {
  return arr.map(r => {
    const o = {
      idx: r.idx,
      name: r.name,
      val: r.val,
      valKind: r.valKind,
      isOn: r.isOn,
    };
    if (r.badge) o.badge = r.badge;
    if (r.desc) o.desc = r.desc;
    if (r.meta) o.meta = r.meta;
    if (r.isSection) o.isSection = true;
    if (r.isDisabled) o.isDisabled = true;
    if (r.showNote) o.showNote = true;
    if (r.optPreview) o.optPreview = true;
    if (r.isWarn) o.isWarn = true;
    if (r.options && r.options.length > 0) {
      o.options = r.options;
      o.currentOption = r.currentOption;
    }
    return o;
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.modsDir || !fs.existsSync(args.modsDir)) {
    console.error(`Error: --mods-dir directory not found: ${args.modsDir || '(empty)'}`);
    process.exit(1);
  }
  const romMaps = loadOptionalRomMaps(args.romDir);
  const lumenMetaMap = loadLumenMetaById(args.lumenRoot);
  console.log(`[extract] romMaps loaded: ${romMaps.length}, lumen meta.json loaded: ${lumenMetaMap.size}`);

  let coreBinary = null;
  const plugins = {};
  let mergedPreservedCount = 0;

  if (args.mergeFile && fs.existsSync(args.mergeFile)) {
    const prevMod = await import(`${pathToFileURL(args.mergeFile).href}?t=${Date.now()}`);
    if (prevMod.EXTRACTED_HOOKS_META?.coreBinary) {
      coreBinary = structuredClone(prevMod.EXTRACTED_HOOKS_META.coreBinary);
    }
    for (const [k, v] of Object.entries(prevMod.EXTRACTED_PLUGIN_HOOKS || {})) {
      // Drop entries whose official source directory no longer exists when --lumen-root is given
      if (lumenMetaMap.size > 0 && !lumenMetaMap.has(k)) continue;
      plugins[k] = overlayMetaIntoPreserved(structuredClone(v), lumenMetaMap.get(k));
      mergedPreservedCount++;
    }
  }

  const scanDirs = [args.modsDir, ...args.extraModsDirs].filter(d => d && fs.existsSync(d));
  let freshCount = 0;

  for (const dir of scanDirs) {
    const allFiles = fs.readdirSync(dir)
      .filter(f => f.toUpperCase().endsWith('.LMD'))
      .sort();

    for (const file of allFiles) {
      const fullPath = path.join(dir, file);
      const bytes = new Uint8Array(fs.readFileSync(fullPath));
      if (file.toUpperCase() === 'LUMEN.LMD') {
        const parsed = parseLmod(bytes, file);
        if (parsed.valid) {
          coreBinary = {
            filename: file.toUpperCase(),
            totalSize: parsed.totalSize,
            codeSize: parsed.header.codeSize,
            bssSize: parsed.header.bssSize,
            wholeCrc32: parsed.wholeCrc32,
            hdrCrc32: parsed.header.hdrCrc32,
            lmet: parsed.lmet,
          };
        }
        continue;
      }

      const parsedLmod = parseLmod(bytes, file);
      const vm = new LumenCoreVM({ romMaps });
      const hdr = vm.loadLmod(bytes);
      vm.initPlugin(1500000);
      const desc = vm.extractFullDescriptor();
      const id = (parsedLmod.lmet?.pluginId || desc.id || file.toUpperCase().replace(/\.LMD$/, '')).toUpperCase();

      plugins[id] = {
        id,
        filename: file.toUpperCase(),
        abiVer: hdr.abiVer,
        totalSize: bytes.length,
        codeSize: hdr.codeSize,
        bssSize: hdr.bssSize,
        crc32: hdr.crc32.toString(16).padStart(8, '0'),
        wholeCrc32: parsedLmod.wholeCrc32,
        lmet: parsedLmod.lmet || null,
        initRc: desc.initRc,
        hookStage: desc.hookRecoveryUsed ? 'S2_CALLSITE' : 'S1_VM_EXEC',
        insnsExecuted: desc.insnsExecuted,
        tabTitle: desc.tabTitle,
        tabSub: desc.tabSub,
        hasPage: desc.hasPage,
        hasAction: desc.hasAction,
        genericFallback: desc.genericFallback,
        mounts: desc.mounts,
        rows: {
          zh: compactRows(desc.rows.zh),
          en: compactRows(desc.rows.en),
        },
        hud: desc.hud,
        overlayTags: desc.overlayTags,
        photoStyles: desc.photoStyles,
        guardedSettings: desc.guardedSettings,
        hooks: {
          osdRegisterPage: desc.hooks.osdRegisterPage,
          osdMountCount: desc.hooks.osdMountCount,
          osdRegisterHud: desc.hooks.osdRegisterHud,
          osdRegisterOverlay: desc.hooks.osdRegisterOverlay,
          psMgrStyles: desc.hooks.psMgrStyles,
          servicesRegistered: desc.hooks.servicesRegistered,
          guardedSettingsCount: desc.hooks.guardedSettingsCount,
          inlineHookCount: desc.hooks.inlineHookCount,
          blHookCount: desc.hooks.blHookCount,
          midHookCount: desc.hooks.midHookCount,
          patchCount: desc.hooks.patchCount,
        },
      };
      freshCount++;
    }
  }

  // Deterministic alphabetical key ordering for clean CI diffs
  const sortedPlugins = {};
  let okCount = 0;
  let uiPluginCount = 0;
  let lmetCount = 0;
  for (const k of Object.keys(plugins).sort()) {
    const p = plugins[k];
    sortedPlugins[k] = p;
    if (p.lmet) lmetCount++;
    if (p.initRc === 0 || (p.mounts && p.mounts.length > 0) || (p.photoStyles && p.photoStyles.length > 0)) okCount++;
    if (p.mounts && p.mounts.length > 0) uiPluginCount++;
  }

  const outContent = `// AUTO-GENERATED BY scripts/extract_lumen_hooks.mjs — DO NOT HAND-EDIT!
// Extracted directly from real compiled AArch64 .LMD binaries:
// - LMET v1 embedded metadata (.rodata.lmet): titleZh, titleEn, summary, version, Core ABI, deps & conflicts
// - Core ABI v15 runtime hooks via LumenCoreVM (lumen_vm.js): menus, HUDs, overlays, photo styles & services

export const EXTRACTED_HOOKS_META = ${JSON.stringify({
    generator: 'scripts/extract_lumen_hooks.mjs',
    vmEngine: 'LumenCoreVM (Pure-JS AArch64 ABI v15)',
    pluginCount: Object.keys(sortedPlugins).length,
    uiPluginCount,
    lmetCount,
    coreBinary,
  }, null, 2)};

export const EXTRACTED_PLUGIN_HOOKS = ${JSON.stringify(sortedPlugins, null, 2)};
`;

  fs.writeFileSync(args.outFile, outContent, 'utf-8');
  console.log(
    `[extract] wrote ${args.outFile} (${(outContent.length / 1024).toFixed(1)} KiB, ` +
    `${Object.keys(sortedPlugins).length} total plugins, ${freshCount} freshly extracted, ` +
    `${mergedPreservedCount} baseline merged, ${lmetCount} LMET v1, ${okCount} active, ${uiPluginCount} with OSD mounts)`
  );
}

main().catch(err => {
  console.error(`[extract] FAIL: ${err.stack || err.message}`);
  process.exit(1);
});
