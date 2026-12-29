#!/usr/bin/env node
/**
 * Verify staged `_site/dist/` binaries against `_site/registry/index.json` and
 * `_site/registry/studio_sync.json` SHA-256 digests, verify `_site/drivers/` kit
 * completeness, and enforce public hygiene redlines.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DRIVER_KIT_MANIFEST } from '../binary_inspect.js';

const siteDir = path.resolve(process.argv[2] || '_site');
const distDir = path.join(siteDir, 'dist');
const forbidden = new Set(['sd.dat', 'cinea2.lmd', 'logc3.lmd']);

if (!fs.existsSync(distDir)) {
  throw new Error(`dist directory not found: ${distDir}`);
}

for (const f of fs.readdirSync(distDir)) {
  const low = f.toLowerCase();
  if (forbidden.has(low) || low.endsWith('.bin') || low.endsWith('.upd')) {
    throw new Error(`Forbidden public file in dist/: ${f}`);
  }
}

const expected = new Map();
const idx = JSON.parse(fs.readFileSync(path.join(siteDir, 'registry/index.json'), 'utf-8'));
for (const p of idx.plugins || []) {
  if (p.dist_path && p.sha256) {
    expected.set(path.basename(p.dist_path), p.sha256);
  }
}
const syncPath = path.join(siteDir, 'registry/studio_sync.json');
if (fs.existsSync(syncPath)) {
  const sync = JSON.parse(fs.readFileSync(syncPath, 'utf-8'));
  for (const bin of [sync.core_binary, sync.wifisrv_binary]) {
    if (bin?.dist_path && bin?.sha256) {
      expected.set(path.basename(bin.dist_path), bin.sha256);
    }
  }
}

let ok = 0;
for (const [fname, wantSha] of expected.entries()) {
  const fp = path.join(distDir, fname);
  if (!fs.existsSync(fp)) {
    throw new Error(`Missing expected dist binary from lumen-builds release: ${fname}`);
  }
  const actual = crypto.createHash('sha256').update(fs.readFileSync(fp)).digest('hex');
  if (actual !== wantSha) {
    throw new Error(`SHA-256 mismatch for ${fname}: expected ${wantSha}, got ${actual}`);
  }
  ok++;
}

// Verify Windows/Linux USB driver kit files are present and contain zero executables
let drvOk = 0;
for (const item of DRIVER_KIT_MANIFEST) {
  const fp = path.join(siteDir, item.src);
  if (!fs.existsSync(fp)) {
    throw new Error(`Missing staged driver kit file: ${item.src}`);
  }
  const st = fs.statSync(fp);
  if (st.size === 0) {
    throw new Error(`Empty driver kit file: ${item.src}`);
  }
  drvOk++;
}
const driversDir = path.join(siteDir, 'drivers');
const walk = (d) => {
  for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
    const full = path.join(d, ent.name);
    if (ent.isDirectory()) walk(full);
    else if (/\.(exe|dll|sys|cat|msi)$/i.test(ent.name)) {
      throw new Error(`Forbidden binary inside drivers/: ${ent.name}`);
    }
  }
};
walk(driversDir);

// Verify registry/l1_patch.json (Pure-L1 V3.7 open-source patch manifest)
const l1Path = path.join(siteDir, 'registry/l1_patch.json');
if (!fs.existsSync(l1Path)) {
  throw new Error('Missing registry/l1_patch.json in staged site');
}
const l1Doc = JSON.parse(fs.readFileSync(l1Path, 'utf-8'));
if (l1Doc.schema !== 'lumen-s5m2-v37-pure-l1-v1' || !l1Doc.loader_b64 || !l1Doc.loader_sha256) {
  throw new Error('Invalid registry/l1_patch.json schema');
}
const loaderBuf = Buffer.from(l1Doc.loader_b64, 'base64');
const actualLoaderSha = crypto.createHash('sha256').update(loaderBuf).digest('hex');
if (actualLoaderSha !== l1Doc.loader_sha256) {
  throw new Error(`l1_patch.json loader_sha256 mismatch: ${actualLoaderSha} != ${l1Doc.loader_sha256}`);
}
if (!fs.existsSync(path.join(siteDir, 'l1_patcher.js'))) {
  throw new Error('Missing l1_patcher.js in staged site');
}

console.log(`[pages] verified ${ok} same-origin dist/ binaries + ${drvOk} driver kit files + V3.7 l1_patch.json (${loaderBuf.length} B)`);
