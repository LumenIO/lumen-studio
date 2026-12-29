// Lumen Studio — Pure-JS S5M2 V3.7 Pure-L1 Firmware Patcher
// Zero external dependencies, zero opaque WASM binaries, zero hardcoded keys, zero Panasonic bytes.
// Implements:
//   1. FIPS-197 5-Round AES-128-CBC T-Table engine (matches tools/packaging/aes_pure.py 1-to-1)
//   2. Raw LZ4 block decompressor + LZ4-HC hash-chain compressor (fits 06_compress_pr < 16 MiB cap)
//   3. Strict S5M2 V3.7 Pure-L1 (sd_loader + eep_fix=1) patcher with full roundtrip & boot_guard checks

import { crc32, hex32, parseUpd, sha256Hex } from './binary_inspect.js';

export const S5M2_V37_STOCK_SIZE = 179207168;
export const S5M2_V37_STOCK_SHA256 = '99180a1738d74d0d0062e146dd0f239f65cb5bca6b49a8d2a1a94a8018d93ffa';
export const PANASONIC_S5M2_FW_URL = 'https://av.jpn.support.panasonic.com/support/global/cs/dsc/download/index4.html';
export const S5M2_AES5_KEY_SHA256 = '6a813558a40be762e944b72e86bacc1aab51c8260068d04b8f3cfc20c1849d92';
export const S5M2_V37_KEY_DRAM_PA = 0x40F9E6B90n;
export const S5M2_V37_KEY_SVC_INDEX = 0x07CF35C8;      // (0x0F9E6B90 / 2)
export const S5M2_V37_KEY_SENTINEL_INDEX = 0x07CF35D0; // 0x40F9E6BA0 = 01 00 00 00 00 00 80 3f (1.0f)
export const S5M2_V37_KEY_SENTINEL_BYTES = new Uint8Array([0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x80, 0x3F]);

const PAYLOAD_DELTA = 0x200;
const DIR_TABLE_OFF = 0x2EC;
const DIR_ENTRY_SIZE = 92;
const VERSION_FIELDS = [0x1C, 0x1E, 0x2BC, 0x2BE];
const CRC_FIELD = 0x40;
const CRC_START = 0x200;

// =========================================================================
// 1. 5-ROUND AES-128-CBC T-TABLE ENGINE (MATHEMATICALLY GENERATED FROM GF(2^8))
// =========================================================================
function gfMul(a, b) {
  let r = 0;
  for (let i = 0; i < 8; i++) {
    if (b & 1) r ^= a;
    const hi = a & 0x80;
    a = (a << 1) & 0xFF;
    if (hi) a ^= 0x1B;
    b >>= 1;
  }
  return r;
}

function gfPow(a, e) {
  let r = 1;
  while (e) {
    if (e & 1) r = gfMul(r, a);
    a = gfMul(a, a);
    e >>= 1;
  }
  return r;
}

function rotl8(x, n) {
  return ((x << n) | (x >>> (8 - n))) & 0xFF;
}

const SBOX = new Uint8Array(256);
const INV_SBOX = new Uint8Array(256);
const Te0 = new Uint32Array(256);
const Te1 = new Uint32Array(256);
const Te2 = new Uint32Array(256);
const Te3 = new Uint32Array(256);
const Td0 = new Uint32Array(256);
const Td1 = new Uint32Array(256);
const Td2 = new Uint32Array(256);
const Td3 = new Uint32Array(256);

(function initAesTables() {
  for (let a = 0; a < 256; a++) {
    const inv = a === 0 ? 0 : gfPow(a, 254);
    const s = inv ^ rotl8(inv, 1) ^ rotl8(inv, 2) ^ rotl8(inv, 3) ^ rotl8(inv, 4) ^ 0x63;
    SBOX[a] = s;
    INV_SBOX[s] = a;
  }
  for (let x = 0; x < 256; x++) {
    const s = SBOX[x];
    const s2 = gfMul(s, 2);
    const s3 = s2 ^ s;
    const e0 = ((s2 << 24) | (s << 16) | (s << 8) | s3) >>> 0;
    Te0[x] = e0;
    Te1[x] = ((e0 >>> 8) | (e0 << 24)) >>> 0;
    Te2[x] = ((e0 >>> 16) | (e0 << 16)) >>> 0;
    Te3[x] = ((e0 >>> 24) | (e0 << 8)) >>> 0;

    const is = INV_SBOX[x];
    const d0 = ((gfMul(is, 14) << 24) | (gfMul(is, 9) << 16) | (gfMul(is, 13) << 8) | gfMul(is, 11)) >>> 0;
    Td0[x] = d0;
    Td1[x] = ((d0 >>> 8) | (d0 << 24)) >>> 0;
    Td2[x] = ((d0 >>> 16) | (d0 << 16)) >>> 0;
    Td3[x] = ((d0 >>> 24) | (d0 << 8)) >>> 0;
  }
})();

function expandKey5(key) {
  if (!(key instanceof Uint8Array) || key.length !== 16) {
    throw new Error('AES-5 密钥必须为 16 字节');
  }
  const rk = new Uint32Array(24); // (5 + 1) * 4 words
  for (let i = 0; i < 4; i++) {
    rk[i] = ((key[i * 4] << 24) | (key[i * 4 + 1] << 16) | (key[i * 4 + 2] << 8) | key[i * 4 + 3]) >>> 0;
  }
  let rcon = 1;
  for (let i = 4; i < 24; i++) {
    let t = rk[i - 1];
    if ((i & 3) === 0) {
      t = ((SBOX[(t >>> 16) & 0xFF] << 24) |
           (SBOX[(t >>> 8) & 0xFF] << 16) |
           (SBOX[t & 0xFF] << 8) |
           SBOX[(t >>> 24) & 0xFF]) >>> 0;
      t = (t ^ (rcon << 24)) >>> 0;
      rcon = gfMul(rcon, 2);
    }
    rk[i] = (rk[i - 4] ^ t) >>> 0;
  }
  return rk;
}

function makeDecKeys5(rk) {
  const drk = new Uint32Array(24);
  for (let r = 0; r <= 5; r++) {
    const src = (5 - r) * 4;
    const dst = r * 4;
    if (r === 0 || r === 5) {
      drk[dst] = rk[src];
      drk[dst + 1] = rk[src + 1];
      drk[dst + 2] = rk[src + 2];
      drk[dst + 3] = rk[src + 3];
    } else {
      for (let j = 0; j < 4; j++) {
        const w = rk[src + j];
        drk[dst + j] = (Td0[SBOX[(w >>> 24) & 0xFF]] ^
                        Td1[SBOX[(w >>> 16) & 0xFF]] ^
                        Td2[SBOX[(w >>> 8) & 0xFF]] ^
                        Td3[SBOX[w & 0xFF]]) >>> 0;
      }
    }
  }
  return drk;
}

export function aes5CbcEncrypt(plain, key, iv) {
  if (plain.length % 16 !== 0) throw new Error('AES-5 CBC 明文长度必须 16 字节对齐');
  const rk = expandKey5(key);
  const out = new Uint8Array(plain.length);
  let p0 = ((iv[0] << 24) | (iv[1] << 16) | (iv[2] << 8) | iv[3]) >>> 0;
  let p1 = ((iv[4] << 24) | (iv[5] << 16) | (iv[6] << 8) | iv[7]) >>> 0;
  let p2 = ((iv[8] << 24) | (iv[9] << 16) | (iv[10] << 8) | iv[11]) >>> 0;
  let p3 = ((iv[12] << 24) | (iv[13] << 16) | (iv[14] << 8) | iv[15]) >>> 0;

  for (let off = 0; off < plain.length; off += 16) {
    let s0 = ((((plain[off] << 24) | (plain[off + 1] << 16) | (plain[off + 2] << 8) | plain[off + 3]) >>> 0) ^ p0 ^ rk[0]) >>> 0;
    let s1 = ((((plain[off + 4] << 24) | (plain[off + 5] << 16) | (plain[off + 6] << 8) | plain[off + 7]) >>> 0) ^ p1 ^ rk[1]) >>> 0;
    let s2 = ((((plain[off + 8] << 24) | (plain[off + 9] << 16) | (plain[off + 10] << 8) | plain[off + 11]) >>> 0) ^ p2 ^ rk[2]) >>> 0;
    let s3 = ((((plain[off + 12] << 24) | (plain[off + 13] << 16) | (plain[off + 14] << 8) | plain[off + 15]) >>> 0) ^ p3 ^ rk[3]) >>> 0;

    for (let b = 4; b <= 16; b += 4) {
      const t0 = (Te0[s0 >>> 24] ^ Te1[(s1 >>> 16) & 0xFF] ^ Te2[(s2 >>> 8) & 0xFF] ^ Te3[s3 & 0xFF] ^ rk[b]) >>> 0;
      const t1 = (Te0[s1 >>> 24] ^ Te1[(s2 >>> 16) & 0xFF] ^ Te2[(s3 >>> 8) & 0xFF] ^ Te3[s0 & 0xFF] ^ rk[b + 1]) >>> 0;
      const t2 = (Te0[s2 >>> 24] ^ Te1[(s3 >>> 16) & 0xFF] ^ Te2[(s0 >>> 8) & 0xFF] ^ Te3[s1 & 0xFF] ^ rk[b + 2]) >>> 0;
      const t3 = (Te0[s3 >>> 24] ^ Te1[(s0 >>> 16) & 0xFF] ^ Te2[(s1 >>> 8) & 0xFF] ^ Te3[s2 & 0xFF] ^ rk[b + 3]) >>> 0;
      s0 = t0; s1 = t1; s2 = t2; s3 = t3;
    }

    p0 = (((SBOX[s0 >>> 24] << 24) | (SBOX[(s1 >>> 16) & 0xFF] << 16) | (SBOX[(s2 >>> 8) & 0xFF] << 8) | SBOX[s3 & 0xFF]) ^ rk[20]) >>> 0;
    p1 = (((SBOX[s1 >>> 24] << 24) | (SBOX[(s2 >>> 16) & 0xFF] << 16) | (SBOX[(s3 >>> 8) & 0xFF] << 8) | SBOX[s0 & 0xFF]) ^ rk[21]) >>> 0;
    p2 = (((SBOX[s2 >>> 24] << 24) | (SBOX[(s3 >>> 16) & 0xFF] << 16) | (SBOX[(s0 >>> 8) & 0xFF] << 8) | SBOX[s1 & 0xFF]) ^ rk[22]) >>> 0;
    p3 = (((SBOX[s3 >>> 24] << 24) | (SBOX[(s0 >>> 16) & 0xFF] << 16) | (SBOX[(s1 >>> 8) & 0xFF] << 8) | SBOX[s2 & 0xFF]) ^ rk[23]) >>> 0;

    out[off] = p0 >>> 24; out[off + 1] = (p0 >>> 16) & 0xFF; out[off + 2] = (p0 >>> 8) & 0xFF; out[off + 3] = p0 & 0xFF;
    out[off + 4] = p1 >>> 24; out[off + 5] = (p1 >>> 16) & 0xFF; out[off + 6] = (p1 >>> 8) & 0xFF; out[off + 7] = p1 & 0xFF;
    out[off + 8] = p2 >>> 24; out[off + 9] = (p2 >>> 16) & 0xFF; out[off + 10] = (p2 >>> 8) & 0xFF; out[off + 11] = p2 & 0xFF;
    out[off + 12] = p3 >>> 24; out[off + 13] = (p3 >>> 16) & 0xFF; out[off + 14] = (p3 >>> 8) & 0xFF; out[off + 15] = p3 & 0xFF;
  }
  return out;
}

export function aes5CbcDecrypt(cipher, key, iv) {
  if (cipher.length % 16 !== 0) throw new Error('AES-5 CBC 密文长度必须 16 字节对齐');
  const drk = makeDecKeys5(expandKey5(key));
  const out = new Uint8Array(cipher.length);
  let p0 = ((iv[0] << 24) | (iv[1] << 16) | (iv[2] << 8) | iv[3]) >>> 0;
  let p1 = ((iv[4] << 24) | (iv[5] << 16) | (iv[6] << 8) | iv[7]) >>> 0;
  let p2 = ((iv[8] << 24) | (iv[9] << 16) | (iv[10] << 8) | iv[11]) >>> 0;
  let p3 = ((iv[12] << 24) | (iv[13] << 16) | (iv[14] << 8) | iv[15]) >>> 0;

  for (let off = 0; off < cipher.length; off += 16) {
    const c0 = ((cipher[off] << 24) | (cipher[off + 1] << 16) | (cipher[off + 2] << 8) | cipher[off + 3]) >>> 0;
    const c1 = ((cipher[off + 4] << 24) | (cipher[off + 5] << 16) | (cipher[off + 6] << 8) | cipher[off + 7]) >>> 0;
    const c2 = ((cipher[off + 8] << 24) | (cipher[off + 9] << 16) | (cipher[off + 10] << 8) | cipher[off + 11]) >>> 0;
    const c3 = ((cipher[off + 12] << 24) | (cipher[off + 13] << 16) | (cipher[off + 14] << 8) | cipher[off + 15]) >>> 0;

    let s0 = (c0 ^ drk[0]) >>> 0;
    let s1 = (c1 ^ drk[1]) >>> 0;
    let s2 = (c2 ^ drk[2]) >>> 0;
    let s3 = (c3 ^ drk[3]) >>> 0;

    for (let b = 4; b <= 16; b += 4) {
      const t0 = (Td0[s0 >>> 24] ^ Td1[(s3 >>> 16) & 0xFF] ^ Td2[(s2 >>> 8) & 0xFF] ^ Td3[s1 & 0xFF] ^ drk[b]) >>> 0;
      const t1 = (Td0[s1 >>> 24] ^ Td1[(s0 >>> 16) & 0xFF] ^ Td2[(s3 >>> 8) & 0xFF] ^ Td3[s2 & 0xFF] ^ drk[b + 1]) >>> 0;
      const t2 = (Td0[s2 >>> 24] ^ Td1[(s1 >>> 16) & 0xFF] ^ Td2[(s0 >>> 8) & 0xFF] ^ Td3[s3 & 0xFF] ^ drk[b + 2]) >>> 0;
      const t3 = (Td0[s3 >>> 24] ^ Td1[(s2 >>> 16) & 0xFF] ^ Td2[(s1 >>> 8) & 0xFF] ^ Td3[s0 & 0xFF] ^ drk[b + 3]) >>> 0;
      s0 = t0; s1 = t1; s2 = t2; s3 = t3;
    }

    const o0 = (((INV_SBOX[s0 >>> 24] << 24) | (INV_SBOX[(s3 >>> 16) & 0xFF] << 16) | (INV_SBOX[(s2 >>> 8) & 0xFF] << 8) | INV_SBOX[s1 & 0xFF]) ^ drk[20] ^ p0) >>> 0;
    const o1 = (((INV_SBOX[s1 >>> 24] << 24) | (INV_SBOX[(s0 >>> 16) & 0xFF] << 16) | (INV_SBOX[(s3 >>> 8) & 0xFF] << 8) | INV_SBOX[s2 & 0xFF]) ^ drk[21] ^ p1) >>> 0;
    const o2 = (((INV_SBOX[s2 >>> 24] << 24) | (INV_SBOX[(s1 >>> 16) & 0xFF] << 16) | (INV_SBOX[(s0 >>> 8) & 0xFF] << 8) | INV_SBOX[s3 & 0xFF]) ^ drk[22] ^ p2) >>> 0;
    const o3 = (((INV_SBOX[s3 >>> 24] << 24) | (INV_SBOX[(s2 >>> 16) & 0xFF] << 16) | (INV_SBOX[(s1 >>> 8) & 0xFF] << 8) | INV_SBOX[s0 & 0xFF]) ^ drk[23] ^ p3) >>> 0;

    out[off] = o0 >>> 24; out[off + 1] = (o0 >>> 16) & 0xFF; out[off + 2] = (o0 >>> 8) & 0xFF; out[off + 3] = o0 & 0xFF;
    out[off + 4] = o1 >>> 24; out[off + 5] = (o1 >>> 16) & 0xFF; out[off + 6] = (o1 >>> 8) & 0xFF; out[off + 7] = o1 & 0xFF;
    out[off + 8] = o2 >>> 24; out[off + 9] = (o2 >>> 16) & 0xFF; out[off + 10] = (o2 >>> 8) & 0xFF; out[off + 11] = o2 & 0xFF;
    out[off + 12] = o3 >>> 24; out[off + 13] = (o3 >>> 16) & 0xFF; out[off + 14] = (o3 >>> 8) & 0xFF; out[off + 15] = o3 & 0xFF;

    p0 = c0; p1 = c1; p2 = c2; p3 = c3;
  }
  return out;
}

// =========================================================================
// 2. RAW LZ4 BLOCK DECOMPRESSOR & LZ4-HC HASH-CHAIN COMPRESSOR
// =========================================================================
export function lz4DecompressBlock(src, expectedSize) {
  const dst = new Uint8Array(expectedSize);
  const sLen = src.length;
  let si = 0;
  let di = 0;

  while (si < sLen) {
    const token = src[si++];
    let litLen = token >>> 4;
    if (litLen === 15) {
      let add;
      do {
        if (si >= sLen) throw new Error('LZ4 解压越界 (literal length)');
        add = src[si++];
        litLen += add;
      } while (add === 255);
    }
    if (si + litLen > sLen || di + litLen > expectedSize) {
      throw new Error('LZ4 解压越界 (literal copy)');
    }
    dst.set(src.subarray(si, si + litLen), di);
    si += litLen;
    di += litLen;
    if (si >= sLen) break;

    if (si + 2 > sLen) throw new Error('LZ4 解压越界 (match offset)');
    const offset = src[si] | (src[si + 1] << 8);
    si += 2;
    if (offset === 0 || offset > di) {
      throw new Error(`LZ4 非法回指偏移: offset=${offset}, di=${di}`);
    }
    let matchLen = (token & 0x0F) + 4;
    if ((token & 0x0F) === 15) {
      let add;
      do {
        if (si >= sLen) throw new Error('LZ4 解压越界 (match length)');
        add = src[si++];
        matchLen += add;
      } while (add === 255);
    }
    if (di + matchLen > expectedSize) {
      throw new Error('LZ4 解压输出超出预期长度');
    }
    let ref = di - offset;
    const end = di + matchLen;
    if (offset >= matchLen) {
      dst.copyWithin(di, ref, ref + matchLen);
      di = end;
    } else {
      while (di < end) dst[di++] = dst[ref++];
    }
  }
  if (di !== expectedSize) {
    throw new Error(`LZ4 解压长度不匹配: ${di} != ${expectedSize}`);
  }
  return dst;
}

// High-compression LZ4 raw block encoder (hash chain + lazy matching).
// Compresses S5M2 V3.7 36 MB 06u_raw to ~15.1 MB (< 16.77 MB slot cap) in ~2-4s in V8.
export function lz4CompressHC(src, { maxChain = 32, goodLen = 28 } = {}) {
  const n = src.length;
  const maxDst = n + Math.ceil(n / 255) + 64;
  const dst = new Uint8Array(maxDst);
  const HASH_BITS = 15;
  const HASH_SIZE = 1 << HASH_BITS;
  const HASH_SHIFT = 32 - HASH_BITS;
  const head = new Int32Array(HASH_SIZE).fill(-1);
  const chain = new Uint16Array(65536); // delta to previous pos with same 4B hash (0 = end)
  const MAX_DIST = 65535;
  const mflimit = n - 12;
  const matchLimit = n - 5;

  let nextInsert = 0;
  let anchor = 0;
  let ip = 0;
  let op = 0;

  function insertUpTo(target) {
    while (nextInsert <= target) {
      const p = nextInsert++;
      const v = (src[p] | (src[p + 1] << 8) | (src[p + 2] << 16) | (src[p + 3] << 24)) | 0;
      const h = Math.imul(v, 2654435761) >>> HASH_SHIFT;
      const prev = head[h];
      const delta = prev >= 0 ? (p - prev) : 0;
      chain[p & 0xFFFF] = (delta > 0 && delta <= MAX_DIST) ? delta : 0;
      head[h] = p;
    }
  }

  let bestLen = 0;
  let bestRef = 0;

  function findBest(pos, minLen) {
    insertUpTo(pos);
    bestLen = minLen;
    bestRef = -1;
    const minPos = pos > MAX_DIST ? pos - MAX_DIST : 0;
    const b0 = src[pos];
    const b1 = src[pos + 1];
    const b2 = src[pos + 2];
    const b3 = src[pos + 3];
    let delta = chain[pos & 0xFFFF];
    let ref = delta > 0 ? pos - delta : -1;
    let steps = maxChain;

    while (ref >= minPos && steps-- > 0) {
      if (src[ref + bestLen] === src[pos + bestLen] &&
          src[ref] === b0 && src[ref + 1] === b1 && src[ref + 2] === b2 && src[ref + 3] === b3) {
        let len = 4;
        const lim = matchLimit - pos;
        while (len < lim && src[ref + len] === src[pos + len]) len++;
        if (len > bestLen) {
          bestLen = len;
          bestRef = ref;
          if (len >= goodLen || pos + len >= matchLimit) break;
        }
      }
      const nextDelta = chain[ref & 0xFFFF];
      if (nextDelta === 0) break;
      ref -= nextDelta;
    }
    return bestRef >= 0;
  }

  function emitSequence(litStart, litEnd, ref, ml) {
    const litLen = litEnd - litStart;
    const mlCode = ml - 4;
    const tokenPos = op++;
    let tok = (litLen >= 15 ? 15 : litLen) << 4;
    tok |= (mlCode >= 15 ? 15 : mlCode);
    dst[tokenPos] = tok;

    if (litLen >= 15) {
      let rem = litLen - 15;
      while (rem >= 255) { dst[op++] = 255; rem -= 255; }
      dst[op++] = rem;
    }
    if (litLen > 0) {
      dst.set(src.subarray(litStart, litEnd), op);
      op += litLen;
    }
    const offset = litEnd - ref;
    dst[op++] = offset & 0xFF;
    dst[op++] = (offset >>> 8) & 0xFF;

    if (mlCode >= 15) {
      let rem = mlCode - 15;
      while (rem >= 255) { dst[op++] = 255; rem -= 255; }
      dst[op++] = rem;
    }
  }

  if (n > 16) {
    while (ip < mflimit) {
      if (!findBest(ip, 3)) {
        ip++;
        continue;
      }
      let curPos = ip;
      let curLen = bestLen;
      let curRef = bestRef;

      // Lazy matching: check if pos+1 gives a strictly longer match
      while (curPos + 1 < mflimit && curLen < goodLen) {
        if (findBest(curPos + 1, curLen)) {
          curPos += 1;
          curLen = bestLen;
          curRef = bestRef;
        } else {
          break;
        }
      }

      emitSequence(anchor, curPos, curRef, curLen);
      ip = curPos + curLen;
      anchor = ip;
    }
  }

  // Emit final trailing literals (must be >= 5 bytes per LZ4 spec)
  const lastLit = n - anchor;
  const tokPos = op++;
  dst[tokPos] = (lastLit >= 15 ? 15 : lastLit) << 4;
  if (lastLit >= 15) {
    let rem = lastLit - 15;
    while (rem >= 255) { dst[op++] = 255; rem -= 255; }
    dst[op++] = rem;
  }
  if (lastLit > 0) {
    dst.set(src.subarray(anchor, n), op);
    op += lastLit;
  }

  return dst.subarray(0, op);
}

// =========================================================================
// 3. S5M2 KEY VERIFICATION & OFFLINE FALLBACK PARSER (ZERO KEY STORAGE)
// =========================================================================
export function hexToBytes(hex) {
  const clean = String(hex || '').replace(/\s+/g, '');
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(clean)) {
    throw new Error('无效的十六进制字符串');
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function base64ToBytes(b64) {
  if (typeof atob === 'function') {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

export async function verifyS5m2AesKeyBytes(keyBytes, expectedSha256 = S5M2_AES5_KEY_SHA256) {
  if (!(keyBytes instanceof Uint8Array) || keyBytes.length !== 16) {
    return { ok: false, sha256: '', error: '密钥长度必须为 16 字节（32 位十六进制）' };
  }
  const sha = await sha256Hex(keyBytes);
  if (sha !== expectedSha256.toLowerCase()) {
    return {
      ok: false,
      sha256: sha,
      error: `密钥 SHA-256 不匹配 S5M2（实算 ${sha.slice(0, 12)}…，期望 ${expectedSha256.slice(0, 12)}…）`,
    };
  }
  return { ok: true, sha256: sha };
}

// Parse Scheme 2 offline fallback input: bare 32-hex, KEY_DC-S5M2.txt, or multi-model KEYS.md
export async function parseManualS5m2KeyText(text, expectedSha256 = S5M2_AES5_KEY_SHA256) {
  const src = String(text || '');
  // Match either contiguous 32-hex or space/colon-separated 16 bytes
  const candidates = new Set();
  for (const m of src.matchAll(/\b([0-9a-fA-F]{32})\b/g)) {
    candidates.add(m[1].toLowerCase());
  }
  const stripped = src.replace(/[^0-9a-fA-F]/g, '');
  if (stripped.length === 32) candidates.add(stripped.toLowerCase());

  if (!candidates.size) {
    throw new Error('未在输入内容中找到 32 位十六进制 S5M2 AES-5 密钥');
  }
  for (const hex of candidates) {
    const bytes = hexToBytes(hex);
    const chk = await verifyS5m2AesKeyBytes(bytes, expectedSha256);
    if (chk.ok) {
      return { keyBytes: bytes, sha256: chk.sha256 };
    }
  }
  throw new Error('输入的密钥未能匹配 S5M2 公开摘要（请核对是否为 DC-S5M2 16 字节 AES-5 密钥）');
}

// =========================================================================
// 4. S5M2 V3.7 PURE-L1 IN-BROWSER PATCHER (1:1 mods/sd_loader + build_package)
// =========================================================================
function readDirEntry(updBytes, idx) {
  const rec = DIR_TABLE_OFF + idx * DIR_ENTRY_SIZE;
  const dv = new DataView(updBytes.buffer, updBytes.byteOffset, updBytes.byteLength);
  let name = '';
  for (let i = 0; i < 12; i++) {
    const c = updBytes[rec + i];
    if (c === 0) break;
    name += String.fromCharCode(c);
  }
  const off = dv.getUint32(rec + 12, true);
  const size = dv.getUint32(rec + 16, true);
  const ramHint = dv.getUint32(rec + 20, true);
  const flags = dv.getUint32(rec + 24, true);
  const h1 = Array.from(updBytes.subarray(rec + 28, rec + 60)).map(b => b.toString(16).padStart(2, '0')).join('');
  const iv = updBytes.subarray(rec + 60, rec + 76);
  return { idx, rec, name, off, size, ramHint, flags, h1, iv };
}

function bytesEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function allZero(u8, start, end) {
  for (let i = start; i < end; i++) if (u8[i] !== 0) return false;
  return true;
}

export async function patchS5m2V37PureL1({
  stockBytes,
  keyBytes,
  patchManifest,
  outputVersion = 0x0380,
  onProgress = () => {},
} = {}) {
  const yieldUi = () => new Promise(r => setTimeout(r, 0));

  if (!(stockBytes instanceof Uint8Array)) throw new Error('请先选择官方 S5M2 V3.7 固件文件');
  if (!patchManifest || patchManifest.schema !== 'lumen-s5m2-v37-pure-l1-v1') {
    throw new Error('缺少有效的 Pure-L1 补丁描述文件 (registry/l1_patch.json)');
  }
  if (outputVersion < 0x0380 || outputVersion > 0x0999) {
    throw new Error(`输出版本 0x${outputVersion.toString(16)} 超出合法范围（须 >= 0x0380）`);
  }

  // 1) Strict V3.7 stock firmware identity gate
  onProgress(5, '正在核验官方 S5M2 V3.7 固件整包 SHA-256（仅限 V3.7）…');
  await yieldUi();
  if (stockBytes.length !== patchManifest.stock_upd_size) {
    throw new Error(
      `文件大小不匹配（当前 ${stockBytes.length.toLocaleString()} B，官方 S5M2 V3.7 应为 ${patchManifest.stock_upd_size.toLocaleString()} B）。` +
      '本补丁器严格仅支持 DC-S5M2 官方 V3.7 固件！'
    );
  }
  const stockSha = await sha256Hex(stockBytes);
  if (stockSha !== patchManifest.stock_upd_sha256.toLowerCase()) {
    throw new Error(
      `固件整包 SHA-256 不匹配官方 S5M2 V3.7（实算 ${stockSha.slice(0, 12)}…，期望 ${patchManifest.stock_upd_sha256.slice(0, 12)}…）。` +
      '请确认拖入的是未经修改的松下官方 DC-S5M2 V3.7 固件文件！'
    );
  }

  // 2) Verify AES-5 key & sd_loader open-source payload integrity
  onProgress(12, '核验 AES-5 密钥摘要与开源 sd_loader 补丁块…');
  const keyChk = await verifyS5m2AesKeyBytes(keyBytes, patchManifest.key_sha256);
  if (!keyChk.ok) throw new Error(keyChk.error);

  const loaderBytes = base64ToBytes(patchManifest.loader_b64);
  const loaderSha = await sha256Hex(loaderBytes);
  if (loaderSha !== patchManifest.loader_sha256.toLowerCase()) {
    throw new Error('sd_loader 补丁载荷 SHA-256 校验失败，已中止');
  }
  if (loaderBytes.length > (patchManifest.loader_limit - patchManifest.loader_off)) {
    throw new Error('sd_loader 载荷超出 4 KiB 洞口上限');
  }

  // 3) Read and decrypt #6 compress_pr (16 MiB)
  const e6 = readDirEntry(stockBytes, 6);
  const e18 = readDirEntry(stockBytes, 18);
  if (e6.name !== 'compress_pr' || e6.flags !== 3 || e6.size !== 0x1000000) {
    throw new Error('目录 #6 compress_pr 布局异常');
  }
  if (e18.name !== 'eep_fix' || e18.flags !== 3 || e18.size !== 0x20000) {
    throw new Error('目录 #18 eep_fix 布局异常');
  }

  onProgress(20, 'AES-5 CBC 解密 #6 compress_pr (16 MiB)…');
  await yieldUi();
  const ct06 = stockBytes.subarray(e6.off + PAYLOAD_DELTA, e6.off + PAYLOAD_DELTA + e6.size);
  const stockPt06 = aes5CbcDecrypt(ct06, keyBytes, e6.iv);
  const pt06Sha = await sha256Hex(stockPt06);
  if (pt06Sha !== e6.h1) {
    throw new Error('#6 compress_pr 解密明文 SHA-256 与目录 h1 不符');
  }

  // 4) Unpack LZ4 06u_raw (36,029,824 B)
  onProgress(32, 'LZ4 解压 06u_raw RTOS 镜像 (34.4 MiB)…');
  await yieldUi();
  const dv06 = new DataView(stockPt06.buffer, stockPt06.byteOffset, stockPt06.byteLength);
  const rawSz = dv06.getUint32(0, true);
  const packedSz = dv06.getUint32(4, true);
  if (rawSz !== patchManifest.raw06_size) {
    throw new Error(`06_compress_pr raw_size 异常: 0x${rawSz.toString(16)}`);
  }
  if (!allZero(stockPt06, 8, 0x800)) {
    throw new Error('06_compress_pr 保留头非零');
  }
  const raw06 = lz4DecompressBlock(stockPt06.subarray(0x800, 0x800 + packedSz), rawSz);

  // 5) Verify EVERY V3.7 stock anchor & apply sd_loader patch (1:1 mods/sd_loader/__init__.py)
  onProgress(42, '核验 V3.7 RTOS 指令锚点并植入 4 KiB sd_loader…');
  await yieldUi();
  const dvRaw = new DataView(raw06.buffer, raw06.byteOffset, raw06.byteLength);
  const caveMark = hexToBytes(patchManifest.cave_mark_hex);
  if (!bytesEqual(raw06.subarray(patchManifest.cave_mark_off, patchManifest.cave_mark_off + caveMark.length), caveMark)) {
    throw new Error('未命中 V3.7 errata trampoline 特征锚点');
  }
  if (!allZero(raw06, patchManifest.cave_mark_off + 16, patchManifest.loader_limit)) {
    throw new Error('V3.7 sd_loader 目标洞口非全零');
  }
  for (const [slotOff, slotCap] of (patchManifest.zero_ranges || [])) {
    if (!allZero(raw06, slotOff, slotOff + slotCap)) {
      throw new Error(`V3.7 保留零区 0x${slotOff.toString(16)} 非全零`);
    }
  }
  if (dvRaw.getUint32(patchManifest.dfs_exit_off, true) !== patchManifest.dfs_exit_word) {
    throw new Error('DFS_Mount_Ex 退出指令不匹配 V3.7');
  }
  const backendLo = dvRaw.getUint32(patchManifest.backend_ptr_off, true);
  const backendHi = dvRaw.getUint32(patchManifest.backend_ptr_off + 4, true);
  if (backendLo !== patchManifest.backend_va_lo || backendHi !== patchManifest.backend_va_hi) {
    throw new Error('DFS_Mount_Ex 后端选择器地址不匹配 V3.7');
  }

  for (const hk of patchManifest.hooks) {
    const seqStart = hk.off - 4 * (hk.stock_words.length - 2);
    for (let i = 0; i < hk.stock_words.length; i++) {
      const actual = dvRaw.getUint32(seqStart + i * 4, true);
      if (actual !== hk.stock_words[i]) {
        throw new Error(`挂载点 0x${hk.off.toString(16)} 周围指令序列不匹配 V3.7`);
      }
    }
  }

  // Apply loader payload + 2 BL instructions
  raw06.set(loaderBytes, patchManifest.loader_off);
  for (const hk of patchManifest.hooks) {
    dvRaw.setUint32(hk.off, hk.patched_bl >>> 0, true);
  }
  // Post-patch verification
  if (!bytesEqual(raw06.subarray(patchManifest.loader_off, patchManifest.loader_off + loaderBytes.length), loaderBytes)) {
    throw new Error('sd_loader 植入回读校验失败');
  }
  for (const hk of patchManifest.hooks) {
    if (dvRaw.getUint32(hk.off, true) !== (hk.patched_bl >>> 0)) {
      throw new Error(`BL 挂载点 0x${hk.off.toString(16)} 回读校验失败`);
    }
  }
  const patchedRaw06Sha = await sha256Hex(raw06);

  // 6) LZ4-HC recompress + mandatory byte-for-byte decompress roundtrip
  onProgress(52, 'LZ4-HC 极限重压缩 06u_raw（约 2–4 秒，压入 16 MiB 分区上限）…');
  await yieldUi();
  const maxPacked = e6.size - 0x800 - 0x200;
  let block06 = lz4CompressHC(raw06, { maxChain: 32, goodLen: 28 });
  if (block06.length > maxPacked) {
    onProgress(64, '启用更深链路 LZ4-HC 二次压缩…');
    await yieldUi();
    block06 = lz4CompressHC(raw06, { maxChain: 128, goodLen: 64 });
  }
  if (block06.length > maxPacked) {
    throw new Error(`06_compress_pr 压缩超限 (${block06.length.toLocaleString()} > ${maxPacked.toLocaleString()})`);
  }

  onProgress(70, `LZ4 压缩完成 (${(block06.length / 1048576).toFixed(2)} MiB，余量 ${((maxPacked - block06.length) / 1048576).toFixed(2)} MiB)，执行逐字节解压回环校验…`);
  await yieldUi();
  const roundtripRaw06 = lz4DecompressBlock(block06, rawSz);
  if (!bytesEqual(roundtripRaw06, raw06)) {
    throw new Error('06_compress_pr LZ4 解压回环校验失败！');
  }

  // Build 16 MiB new_pt06 (0xFF padded, exact stock header 0..0x800 with updated packed_sz)
  const newPt06 = new Uint8Array(e6.size);
  newPt06.fill(0xFF);
  newPt06.set(stockPt06.subarray(0, 0x800), 0);
  const newDv06 = new DataView(newPt06.buffer);
  newDv06.setUint32(0, rawSz, true);
  newDv06.setUint32(4, block06.length, true);
  newPt06.set(block06, 0x800);

  // 7) AES-5 CBC encrypt #6 + mandatory decrypt roundtrip
  onProgress(78, 'AES-5 CBC 重加密 #6 compress_pr 并执行解密回环校验…');
  await yieldUi();
  const newCt06 = aes5CbcEncrypt(newPt06, keyBytes, e6.iv);
  const decBack06 = aes5CbcDecrypt(newCt06, keyBytes, e6.iv);
  if (!bytesEqual(decBack06, newPt06)) {
    throw new Error('#6 compress_pr AES-5 加密回环校验失败！');
  }

  // 8) Decrypt #18 eep_fix, set +0x1801A = 0x0001, re-encrypt, roundtrip verify, compute h1[18]
  onProgress(86, '更新 #18 eep_fix 策略位 (+0x1801A = 1) 并执行解密回环校验…');
  await yieldUi();
  const ct18 = stockBytes.subarray(e18.off + PAYLOAD_DELTA, e18.off + PAYLOAD_DELTA + e18.size);
  const stockPt18 = aes5CbcDecrypt(ct18, keyBytes, e18.iv);
  const pt18Sha = await sha256Hex(stockPt18);
  if (pt18Sha !== e18.h1) {
    throw new Error('#18 eep_fix 解密明文 SHA-256 与目录 h1 不符');
  }
  const polOff = patchManifest.eep_fix_policy_off;
  const oldPol = stockPt18[polOff] | (stockPt18[polOff + 1] << 8);
  if (oldPol !== 0x0000) {
    throw new Error(`#18 eep_fix +0x${polOff.toString(16)} 原值异常 (0x${oldPol.toString(16)} != 0x0000)`);
  }
  const newPt18 = new Uint8Array(stockPt18);
  newPt18[polOff] = 0x01;
  newPt18[polOff + 1] = 0x00;
  const newH1_18 = await sha256Hex(newPt18);
  const newCt18 = aes5CbcEncrypt(newPt18, keyBytes, e18.iv);
  const decBack18 = aes5CbcDecrypt(newCt18, keyBytes, e18.iv);
  if (!bytesEqual(decBack18, newPt18)) {
    throw new Error('#18 eep_fix AES-5 加密回环校验失败！');
  }

  // 9) Assemble final 179,207,168 B UPD container (strictly freezing 01_loader1, 05_program, & 55 other partitions)
  onProgress(92, '封装 170.9 MB UPD 容器并重算全量 CRC32…');
  await yieldUi();
  const pkg = new Uint8Array(stockBytes);
  const pkgDv = new DataView(pkg.buffer);
  for (const off of VERSION_FIELDS) {
    pkgDv.setUint16(off, outputVersion & 0xFFFF, true);
  }
  // Write encrypted #6 (retains stock directory h1[6], matching build_package.py + recovery_guard.py)
  pkg.set(newCt06, e6.off + PAYLOAD_DELTA);
  // Write encrypted #18 + update directory h1[18]
  pkg.set(newCt18, e18.off + PAYLOAD_DELTA);
  pkg.set(hexToBytes(newH1_18), e18.rec + 28);

  const newCrc = crc32(pkg.subarray(CRC_START));
  pkgDv.setUint32(CRC_FIELD, newCrc, true);

  // 10) Built-in final boot_guard & parseUpd audit
  onProgress(97, '执行最终上机前引导链与 CRC32 门禁复核…');
  await yieldUi();
  const parsed = parseUpd(pkg, 'S5M2_V38.BIN');
  if (!parsed.valid || !parsed.crcOk || !parsed.versionOk || !parsed.bootChainOk || parsed.loader1Status !== 'stock') {
    throw new Error(`最终固件门禁复核未通过：${parsed.error || '引导链或 CRC32 异常'}`);
  }

  onProgress(100, `纯 L1 基座固件生成并核验通过 · CRC32=0x${hex32(newCrc)}`);
  return {
    bytes: pkg,
    filename: 'S5M2_V38.BIN',
    parsed,
    crc32: hex32(newCrc),
    packed06Size: block06.length,
    packed06Margin: maxPacked - block06.length,
    patchedRaw06Sha256: patchedRaw06Sha,
    eepFixH1: newH1_18,
  };
}

// =========================================================================
// 4. OFFICIAL PANASONIC .ZIP IN-MEMORY EXTRACTOR (STORED + DEFLATE-RAW)
// =========================================================================
function findZipEocdOffset(bytes) {
  const minOff = Math.max(0, bytes.length - 65557);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = bytes.length - 22; i >= minOff; i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      const commentLen = dv.getUint16(i + 20, true);
      if (i + 22 + commentLen === bytes.length) return i;
    }
  }
  return -1;
}

async function inflateRawBytes(compBytes, expectedSize, onProgress = () => {}) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('当前浏览器不支持原生 DecompressionStream，请先在本机手动解压 .zip 后拖入 S5m2_V37.bin');
  }
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  const writePromise = (async () => {
    const CHUNK = 4 * 1024 * 1024;
    for (let off = 0; off < compBytes.length; off += CHUNK) {
      await writer.write(compBytes.subarray(off, Math.min(compBytes.length, off + CHUNK)));
    }
    await writer.close();
  })();

  const reader = ds.readable.getReader();
  const out = new Uint8Array(expectedSize);
  let outPos = 0;
  let lastPct = -1;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (outPos + value.length > expectedSize) {
        throw new Error(`ZIP 解压后大小超过预期 (${expectedSize.toLocaleString()} B)`);
      }
      out.set(value, outPos);
      outPos += value.length;
      const pct = Math.min(99, Math.floor((outPos / expectedSize) * 100));
      if (pct >= lastPct + 10) {
        lastPct = pct;
        onProgress(`正在内存中解压官方 .zip (${pct}%)…`);
      }
    }
  } finally {
    await writePromise.catch(() => {});
  }
  if (outPos !== expectedSize) {
    throw new Error(`ZIP 解压长度不匹配：实得 ${outPos.toLocaleString()} B，预期 ${expectedSize.toLocaleString()} B`);
  }
  return out;
}

/**
 * Accepts either raw Panasonic stock firmware bytes (.bin / .upd) or the official
 * Panasonic .zip archive (e.g. S5m2_V37.zip) and extracts the inner firmware binary
 * in browser memory using standard ZIP Central Directory + DecompressionStream('deflate-raw').
 *
 * When `expectedSize` is set (default: S5M2_V37_STOCK_SIZE), wrong-version ZIPs are rejected
 * immediately from the Central Directory before allocating or decompressing 179 MB!
 */
export async function extractStockV37BinFromFileBytes(
  fileBytes,
  filename = 'S5m2_V37.bin',
  { expectedSize = S5M2_V37_STOCK_SIZE, onProgress = () => {} } = {},
) {
  const bytes = fileBytes instanceof Uint8Array ? fileBytes : new Uint8Array(fileBytes);
  if (bytes.length < 4) {
    return { bytes, filename, fromZip: false };
  }
  const isZip = bytes[0] === 0x50 && bytes[1] === 0x4B && bytes[2] === 0x03 && bytes[3] === 0x04;
  if (!isZip) {
    return { bytes, filename, fromZip: false };
  }

  const eocdOff = findZipEocdOffset(bytes);
  if (eocdOff < 0) {
    throw new Error(`文件 ${filename} 带有 ZIP 头但缺少有效的中央目录 (EOCD)，请重新从松下官网下载`);
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entryCount = dv.getUint16(eocdOff + 10, true);
  const cdSize = dv.getUint32(eocdOff + 12, true);
  const cdOff = dv.getUint32(eocdOff + 16, true);
  if (cdOff + cdSize > bytes.length) {
    throw new Error(`ZIP 中央目录越界，文件 ${filename} 可能未下载完整`);
  }

  const td = new TextDecoder('utf-8');
  const entries = [];
  let pos = cdOff;
  for (let i = 0; i < entryCount && pos + 46 <= cdOff + cdSize; i++) {
    if (dv.getUint32(pos, true) !== 0x02014b50) break;
    const method = dv.getUint16(pos + 10, true);
    const entryCrc = dv.getUint32(pos + 16, true);
    const compSize = dv.getUint32(pos + 20, true);
    const uncompSize = dv.getUint32(pos + 24, true);
    const nameLen = dv.getUint16(pos + 28, true);
    const extraLen = dv.getUint16(pos + 30, true);
    const commentLen = dv.getUint16(pos + 32, true);
    const localOff = dv.getUint32(pos + 42, true);
    const name = td.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
    const baseName = name.split('/').pop() || name;
    entries.push({ name, baseName, method, crc32: entryCrc, compSize, uncompSize, localOff });
    pos += 46 + nameLen + extraLen + commentLen;
  }

  const candidates = entries.filter(e =>
    !e.name.endsWith('/') &&
    !e.name.startsWith('__MACOSX/') &&
    /\.(bin|upd)$/i.test(e.baseName)
  );
  if (!candidates.length) {
    throw new Error(`压缩包 ${filename} 中未找到 .bin / .upd 固件文件`);
  }

  // Prefer exact expectedSize match; otherwise pick the largest firmware entry so error reports it clearly
  candidates.sort((a, b) => {
    const aExact = expectedSize && a.uncompSize === expectedSize ? 1 : 0;
    const bExact = expectedSize && b.uncompSize === expectedSize ? 1 : 0;
    if (aExact !== bExact) return bExact - aExact;
    return b.uncompSize - a.uncompSize;
  });
  const target = candidates[0];

  if (expectedSize && target.uncompSize !== expectedSize) {
    throw new Error(
      `压缩包内固件 ${target.baseName} 大小为 ${target.uncompSize.toLocaleString()} B，` +
      `与松下官方 DC-S5M2 V3.7 (${expectedSize.toLocaleString()} B) 不符！` +
      '本补丁器严格仅支持未经修改的官方 V3.7 原厂包。'
    );
  }
  if (target.uncompSize > 256 * 1024 * 1024) {
    throw new Error(`ZIP 条目 ${target.baseName} 体积超过 256 MiB 安全上限，已拦截`);
  }

  if (target.localOff + 30 > bytes.length || dv.getUint32(target.localOff, true) !== 0x04034b50) {
    throw new Error(`ZIP 本地文件头损坏 (${target.baseName})`);
  }
  const lNameLen = dv.getUint16(target.localOff + 26, true);
  const lExtraLen = dv.getUint16(target.localOff + 28, true);
  const dataOff = target.localOff + 30 + lNameLen + lExtraLen;
  if (dataOff + target.compSize > bytes.length) {
    throw new Error(`ZIP 数据段截断 (${target.baseName})，请确认官网压缩包已完整下载`);
  }

  const compSlice = bytes.subarray(dataOff, dataOff + target.compSize);
  let outBytes;
  if (target.method === 0) {
    onProgress(`正在从 ${filename} 提取 ${target.baseName} (未压缩)…`);
    outBytes = new Uint8Array(compSlice);
  } else if (target.method === 8) {
    onProgress(`正在内存中解压 ${filename} → ${target.baseName}…`);
    outBytes = await inflateRawBytes(compSlice, target.uncompSize, onProgress);
  } else {
    throw new Error(`不支持的 ZIP 压缩算法 (method=${target.method})，请先手动解压后拖入 .bin`);
  }

  const calcCrc = crc32(outBytes);
  if (calcCrc !== target.crc32) {
    throw new Error(`ZIP 解压校验失败：${target.baseName} CRC32 不一致 (0x${hex32(calcCrc)} != 0x${hex32(target.crc32)})`);
  }
  return {
    bytes: outBytes,
    filename: target.baseName,
    fromZip: true,
    zipFilename: filename,
  };
}
