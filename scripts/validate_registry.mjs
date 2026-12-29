#!/usr/bin/env node
/**
 * Validate `registry/plugins/*.json`, `registry/studio_sync.json`, optionally verify
 * compiled `.LMD` binaries via `binary_inspect.js` + `LumenCoreVM`, and generate/check
 * `registry/index.json`.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseLmod } from '../binary_inspect.js';
import { LumenCoreVM } from '../lumen_vm.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_ROOT = path.resolve(__dirname, '..');
const REG_DIR = path.join(STUDIO_ROOT, 'registry');
const PLUGINS_DIR = path.join(REG_DIR, 'plugins');
const INDEX_PATH = path.join(REG_DIR, 'index.json');
const SYNC_PATH = path.join(REG_DIR, 'studio_sync.json');
const L1_PATCH_PATH = path.join(REG_DIR, 'l1_patch.json');

const VALID_TIERS = new Set(['experimental', 'qemu_verified', 'hw_verified']);
const VALID_CATS = new Set(['quality', 'shoot', 'display', 'extensions', 'service', 'af']);
const VALID_ASSET_TIERS = new Set(['pure_source', 'system_service', 'stock_asset']);
const FORBIDDEN_PUBLIC_FILES = new Set(['sd.dat', 'cinea2.lmd', 'logc3.lmd']);
const ID_RE = /^[A-Z0-9_]{2,8}$/;
const SEMVER_RE = /^\d+\.\d+\.\d+$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const CRC32_RE = /^[0-9a-f]{8}$/;
const DIST_PATH_RE = /^dist\/[A-Z0-9_]{2,12}\.(LMD|ELF)$/;

function parseArgs(argv) {
  const out = { writeIndex: false, checkIndex: false, lmdDir: '', verifyDownloads: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--write-index') out.writeIndex = true;
    else if (argv[i] === '--check-index') out.checkIndex = true;
    else if (argv[i] === '--verify-downloads') out.verifyDownloads = true;
    else if (argv[i] === '--lmd-dir' && argv[i + 1]) out.lmdDir = path.resolve(argv[++i]);
  }
  return out;
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function checkPublicSafetyName(name, ctx) {
  const base = path.basename(String(name || '')).toLowerCase();
  assert(!FORBIDDEN_PUBLIC_FILES.has(base), `${ctx}: forbidden public file ${base}`);
  assert(!base.endsWith('.bin') && !base.endsWith('.upd'), `${ctx}: firmware container ${base} forbidden in public studio`);
}

function validateEntry(file, entry) {
  const expectedId = path.basename(file, '.json');
  assert(entry && typeof entry === 'object' && !Array.isArray(entry), `${file}: root must be an object`);
  assert(ID_RE.test(entry.plugin_id || ''), `${file}: plugin_id must match ${ID_RE}`);
  assert(entry.plugin_id === expectedId, `${file}: filename must match plugin_id (${entry.plugin_id}.json)`);
  assert(SEMVER_RE.test(entry.version || ''), `${file}: version must be semver (x.y.z)`);
  assert(Number.isInteger(entry.core_abi_min) && entry.core_abi_min >= 1, `${file}: invalid core_abi_min`);
  assert(VALID_TIERS.has(entry.verify_tier), `${file}: invalid verify_tier ${entry.verify_tier}`);
  assert(VALID_CATS.has(entry.category), `${file}: invalid category ${entry.category}`);
  assert(VALID_ASSET_TIERS.has(entry.asset_tier || 'pure_source'), `${file}: invalid asset_tier`);
  assert(typeof entry.repo === 'string' && entry.repo.startsWith('https://'), `${file}: repo must be https:// URL`);
  assert(typeof entry.title_en === 'string' && entry.title_en.length > 0, `${file}: title_en required`);
  assert(typeof entry.summary === 'string' && entry.summary.length > 0, `${file}: summary required`);
  if (entry.sha256) {
    assert(SHA256_RE.test(entry.sha256), `${file}: sha256 must be lowercase 64-hex`);
  }
  if (entry.crc32) {
    assert(CRC32_RE.test(entry.crc32), `${file}: crc32 must be lowercase 8-hex`);
  }
  if (entry.dist_path) {
    assert(DIST_PATH_RE.test(entry.dist_path), `${file}: dist_path must match ${DIST_PATH_RE}`);
    checkPublicSafetyName(entry.dist_path, file);
    assert(SHA256_RE.test(entry.sha256 || ''), `${file}: dist_path requires lowercase 64-hex sha256`);
  }
  if (entry.download_url) {
    assert(entry.download_url.startsWith('https://'), `${file}: download_url must use https://`);
    checkPublicSafetyName(entry.download_url, file);
    assert(SHA256_RE.test(entry.sha256 || ''), `${file}: download_url requires lowercase 64-hex sha256`);
  }
  if (entry.release_tag) {
    assert(typeof entry.release_tag === 'string' && entry.release_tag.trim().length > 0, `${file}: invalid release_tag`);
  }
  if (entry.release_url) {
    assert(typeof entry.release_url === 'string' && entry.release_url.startsWith('https://'), `${file}: release_url must use https://`);
  }
  if (entry.source_release_download_url) {
    assert(entry.source_release_download_url.startsWith('https://'), `${file}: source_release_download_url must use https://`);
    checkPublicSafetyName(entry.source_release_download_url, file);
  }
  if (entry.needs_assets) {
    assert(Array.isArray(entry.needs_assets) && entry.needs_assets.every(x => typeof x === 'string'), `${file}: needs_assets must be string[]`);
  }
  if (entry.plugin_id === 'CINEA2' || entry.plugin_id === 'LOGC3') {
    assert(!entry.download_url, `${file}: stock color-science plugins must not publish public binary download_url`);
    assert(!entry.dist_path, `${file}: stock color-science plugins must not publish public dist_path`);
    assert(!entry.source_release_download_url, `${file}: stock color-science plugins must not publish source_release_download_url`);
  }
}

function validateSyncManifest() {
  if (!fs.existsSync(SYNC_PATH)) return;
  const doc = JSON.parse(fs.readFileSync(SYNC_PATH, 'utf-8'));
  assert(doc && typeof doc === 'object', 'studio_sync.json: root must be an object');
  assert(doc.schema_version === 1, 'studio_sync.json: schema_version must be 1');
  assert(typeof doc.lumen_commit === 'string' && doc.lumen_commit.length >= 7, 'studio_sync.json: lumen_commit required');
  if (doc.core_binary) {
    if (doc.core_binary.sha256) assert(SHA256_RE.test(doc.core_binary.sha256), 'studio_sync.json: invalid core_binary.sha256');
    if (doc.core_binary.dist_path) checkPublicSafetyName(doc.core_binary.dist_path, 'studio_sync.json:core_binary');
  }
  if (doc.wifisrv_binary) {
    if (doc.wifisrv_binary.sha256) assert(SHA256_RE.test(doc.wifisrv_binary.sha256), 'studio_sync.json: invalid wifisrv_binary.sha256');
    if (doc.wifisrv_binary.dist_path) checkPublicSafetyName(doc.wifisrv_binary.dist_path, 'studio_sync.json:wifisrv_binary');
  }
  for (const pr of (doc.plugin_releases || [])) {
    assert(ID_RE.test(pr.plugin_id || ''), `studio_sync.json: invalid plugin_releases entry ${pr.plugin_id}`);
    assert(pr.plugin_id !== 'CINEA2' && pr.plugin_id !== 'LOGC3', `studio_sync.json: forbidden plugin ${pr.plugin_id} in plugin_releases`);
    if (pr.dist_path) checkPublicSafetyName(pr.dist_path, `studio_sync.json:plugin_releases:${pr.plugin_id}`);
    if (pr.sha256) assert(SHA256_RE.test(pr.sha256), `studio_sync.json: invalid sha256 for ${pr.plugin_id}`);
  }
  for (const rel of (doc.public_releases || [])) {
    assert(rel.status === 'hw_verified' || rel.status === 'qemu_verified', `studio_sync.json: unverified release ${rel.tag} leaked`);
    for (const a of (rel.assets || [])) {
      checkPublicSafetyName(a.name, `studio_sync.json:release:${rel.tag}`);
      for (const ze of (a.entries || [])) {
        checkPublicSafetyName(ze, `studio_sync.json:release:${rel.tag}:${a.name}`);
      }
    }
  }
}

function validateL1PatchManifest() {
  if (!fs.existsSync(L1_PATCH_PATH)) return;
  const doc = JSON.parse(fs.readFileSync(L1_PATCH_PATH, 'utf-8'));
  assert(doc && typeof doc === 'object', 'l1_patch.json: root must be an object');
  assert(doc.schema === 'lumen-s5m2-v37-pure-l1-v1', `l1_patch.json: unsupported schema ${doc.schema}`);
  assert(doc.target_fw_hex === '0x0374', 'l1_patch.json: target must be V3.7 (0x0374)');
  assert(doc.output_fw_hex === '0x0380', 'l1_patch.json: output must be V3.80 (0x0380)');
  assert(SHA256_RE.test(doc.stock_upd_sha256 || ''), 'l1_patch.json: invalid stock_upd_sha256');
  assert(SHA256_RE.test(doc.key_sha256 || ''), 'l1_patch.json: invalid key_sha256');
  assert(!JSON.stringify(doc).toLowerCase().includes('key_hex'), 'l1_patch.json: forbidden plaintext key field');
  const loaderBytes = Buffer.from(doc.loader_b64 || '', 'base64');
  assert(loaderBytes.length === doc.loader_size && loaderBytes.length > 0, 'l1_patch.json: loader size mismatch');
  assert(loaderBytes.length <= (doc.loader_limit - doc.loader_off), 'l1_patch.json: loader exceeds cave limit');
  const sha = crypto.createHash('sha256').update(loaderBytes).digest('hex');
  assert(sha === doc.loader_sha256, `l1_patch.json: loader sha256 mismatch (${sha} != ${doc.loader_sha256})`);
}

function verifyBinary(bytes, filename, expectedId, expectedSha256 = '') {
  if (expectedSha256) {
    const actual = crypto.createHash('sha256').update(bytes).digest('hex');
    assert(actual === expectedSha256, `${filename}: sha256 mismatch (expected ${expectedSha256}, got ${actual})`);
  }
  const parsed = parseLmod(bytes, filename);
  assert(parsed.valid && parsed.header.innerCrcOk, `${filename}: invalid LMOD header or CRC32`);
  assert(parsed.lmet, `${filename}: missing embedded LMET v1 metadata`);
  assert(parsed.lmet.pluginId === expectedId, `${filename}: LMET pluginId ${parsed.lmet.pluginId} != ${expectedId}`);

  const vm = new LumenCoreVM({ romMaps: [] });
  vm.loadLmod(bytes);
  vm.initPlugin(1500000);
  const desc = vm.extractFullDescriptor();
  assert(!vm.unsupportedInsn, `${filename}: unsupported AArch64 instruction ${JSON.stringify(vm.unsupportedInsn)}`);
  return { parsed, desc };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  assert(fs.existsSync(PLUGINS_DIR), `Registry plugins directory missing: ${PLUGINS_DIR}`);

  const files = fs.readdirSync(PLUGINS_DIR).filter(f => f.endsWith('.json')).sort();
  assert(files.length > 0, 'registry/plugins/ contains no manifests');

  const entries = [];
  const seen = new Set();
  for (const file of files) {
    const raw = JSON.parse(fs.readFileSync(path.join(PLUGINS_DIR, file), 'utf-8'));
    validateEntry(file, raw);
    assert(!seen.has(raw.plugin_id), `Duplicate plugin_id: ${raw.plugin_id}`);
    seen.add(raw.plugin_id);
    entries.push(raw);
  }

  entries.sort((a, b) => (a.load_priority ?? 40) - (b.load_priority ?? 40) || a.plugin_id.localeCompare(b.plugin_id));
  validateSyncManifest();
  validateL1PatchManifest();

  let verifiedBins = 0;
  if (args.lmdDir) {
    for (const e of entries) {
      const lmdPath = path.join(args.lmdDir, `${e.plugin_id}.LMD`);
      if (!fs.existsSync(lmdPath)) continue;
      const bytes = new Uint8Array(fs.readFileSync(lmdPath));
      const { parsed, desc } = verifyBinary(bytes, `${e.plugin_id}.LMD`, e.plugin_id, e.sha256 || '');
      verifiedBins++;
      console.log(
        `  [LMD OK] ${e.plugin_id.padEnd(9)} v${parsed.lmet.version} abi>=${parsed.lmet.coreAbiMin} ` +
        `rc=${desc.initRc} mounts=${desc.mounts.length} rows=${desc.rows.zh.length}`
      );
    }
  }

  if (args.verifyDownloads) {
    for (const e of entries) {
      if (!e.download_url) continue;
      const res = await fetch(e.download_url);
      assert(res.ok, `${e.plugin_id}: download failed HTTP ${res.status} (${e.download_url})`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      verifyBinary(bytes, `${e.plugin_id}.LMD`, e.plugin_id, e.sha256);
      verifiedBins++;
      console.log(`  [URL OK] ${e.plugin_id} verified sha256 + LMET + LumenCoreVM`);
    }
  }

  const indexDoc = {
    schema_version: 1,
    plugin_count: entries.length,
    plugins: entries,
  };
  const rendered = JSON.stringify(indexDoc, null, 2) + '\n';

  if (args.writeIndex) {
    fs.writeFileSync(INDEX_PATH, rendered, 'utf-8');
    console.log(`[registry] wrote ${INDEX_PATH} (${entries.length} entries)`);
  } else if (args.checkIndex) {
    assert(fs.existsSync(INDEX_PATH), `Missing ${INDEX_PATH}; run: node scripts/validate_registry.mjs --write-index`);
    const current = fs.readFileSync(INDEX_PATH, 'utf-8');
    assert(current === rendered, 'registry/index.json is out of date; run: node scripts/validate_registry.mjs --write-index');
  }

  console.log(`[registry] PASS: ${entries.length} plugin manifests valid (binaries verified: ${verifiedBins})`);
}

main().catch(err => {
  console.error(`[registry] FAIL: ${err.message}`);
  process.exit(1);
});
