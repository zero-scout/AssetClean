const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const SHA256_INIT = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);

const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

function toBytes(input: Uint8Array | string): Uint8Array {
  return typeof input === "string" ? new TextEncoder().encode(input) : input;
}

/** Pure JS synchronous SHA-256 (returns 32 bytes), safe in browser & Node without SubtleCrypto async. */
export function sha256Bytes(data: Uint8Array | string): Uint8Array {
  const bytes = toBytes(data);
  const len = bytes.length;
  const totalLen = Math.ceil((len + 9) / 64) * 64;
  const padded = new Uint8Array(totalLen);
  padded.set(bytes, 0);
  padded[len] = 0x80;

  const view = new DataView(padded.buffer);
  const bitLenHi = Math.floor((len * 8) / 0x1_0000_0000);
  const bitLenLo = (len * 8) >>> 0;
  view.setUint32(totalLen - 8, bitLenHi, false);
  view.setUint32(totalLen - 4, bitLenLo, false);

  const H = new Uint32Array(SHA256_INIT);
  const w = new Uint32Array(64);

  for (let offset = 0; offset < totalLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }

    let a = H[0]!;
    let b = H[1]!;
    let c = H[2]!;
    let d = H[3]!;
    let e = H[4]!;
    let f = H[5]!;
    let g = H[6]!;
    let h = H[7]!;

    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    H[0] = (H[0]! + a) >>> 0;
    H[1] = (H[1]! + b) >>> 0;
    H[2] = (H[2]! + c) >>> 0;
    H[3] = (H[3]! + d) >>> 0;
    H[4] = (H[4]! + e) >>> 0;
    H[5] = (H[5]! + f) >>> 0;
    H[6] = (H[6]! + g) >>> 0;
    H[7] = (H[7]! + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < 8; i += 1) {
    outView.setUint32(i * 4, H[i]!, false);
  }
  return out;
}

export function sha256Hex(data: Uint8Array | string): string {
  const bytes = sha256Bytes(data);
  let hex = "";
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i]!.toString(16).padStart(2, "0");
  }
  return hex;
}

/** Unity asset GUID: 32 lowercase hex chars derived deterministically from namespace + key. */
export function deterministicGuid32(ns: string, key: string): string {
  return sha256Hex(`${ns}:${key}`).slice(0, 32);
}

/** RFC-4122 v4 formatted 36-char UUID derived deterministically from namespace + key (for Cocos 2.4 .meta). */
export function deterministicUuid36(ns: string, key: string): string {
  const b = new Uint8Array(sha256Bytes(`${ns}:${key}`).slice(0, 16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

/** Positive 52-bit Unity YAML fileID in [1e12, 8.999e15] (always <= Number.MAX_SAFE_INTEGER). */
export function deterministicFileId52(ns: string, key: string): number {
  const b = sha256Bytes(`${ns}:${key}`);
  let v = 0n;
  for (let i = 0; i < 7; i += 1) {
    v = (v << 8n) | BigInt(b[i]!);
  }
  const min = 1_000_000_000_000n;
  const span = 7_999_999_999_999_000n;
  return Number(min + (v % span));
}

/** Safe single-segment directory/scene/prefab name for engine projects. */
export function safeEngineName(name: string, fallback = "AssetCleanUI"): string {
  const cleaned = String(name || "")
    .trim()
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "-")
    .replace(/^\.+/, "")
    .replace(/\s+/g, "_");
  return cleaned || fallback;
}

/** Produce a deterministic, ASCII-safe UE FName / asset identifier (max 48 chars). */
export function safeUnrealIdentifier(raw: string, prefix = "AC", fallbackSeed = "item"): string {
  const ascii = String(raw || "")
    .replace(/\.[^.]+$/, "")
    .replace(/[^A-Za-z0-9_]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "");
  const hasAsciiWord = /[A-Za-z0-9]{2,}/.test(ascii);
  if (hasAsciiWord) {
    const trimmed = ascii.slice(0, 42);
    const needsPrefix = /^[0-9]/.test(trimmed) || (prefix && !trimmed.startsWith(`${prefix}_`));
    return needsPrefix && prefix ? `${prefix}_${trimmed}` : trimmed;
  }
  const hash = sha256Hex(`ue-id:${fallbackSeed}:${raw}`).slice(0, 8);
  return `${prefix || "AC"}_${hash}`;
}

export function unrealProjectName(name: string): string {
  return safeUnrealIdentifier(safeEngineName(name), "", name);
}
