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

const hex32 = (n: number) => (n >>> 0).toString(16).padStart(8, "0");

function compressSha256Block(H: Uint32Array, w: Uint32Array, buf: Uint8Array, offset: number): void {
  for (let i = 0; i < 16; i += 1) {
    const p = offset + (i << 2);
    w[i] = ((buf[p]! << 24) | (buf[p + 1]! << 16) | (buf[p + 2]! << 8) | buf[p + 3]!) >>> 0;
  }
  for (let i = 16; i < 64; i += 1) {
    const w15 = w[i - 15]!;
    const w2 = w[i - 2]!;
    const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
    const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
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
    const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
    const ch = (e & f) ^ (~e & g);
    const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) | 0;
    const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
    const maj = (a & b) ^ (a & c) ^ (b & c);
    const temp2 = (S0 + maj) | 0;
    h = g; g = f; f = e; e = (d + temp1) | 0;
    d = c; c = b; b = a; a = (temp1 + temp2) | 0;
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

/** 纯 JS 流式 SHA-256 兜底：零整块 padded 拷贝，直接按 64 字节块流式读取；在非 HTTPS / 非 localhost 无 crypto.subtle 时仍可精确计算摘要。 */
export function sha256HexSync(bytes: Uint8Array): string {
  const len = bytes.length;
  const H = new Uint32Array(SHA256_INIT);
  const w = new Uint32Array(64);

  const rem = len & 63;
  const fullEnd = len - rem;
  for (let offset = 0; offset < fullEnd; offset += 64) {
    compressSha256Block(H, w, bytes, offset);
  }

  const tailLen = rem >= 56 ? 128 : 64;
  const tail = new Uint8Array(tailLen);
  if (rem > 0) {
    tail.set(bytes.subarray(fullEnd, len), 0);
  }
  tail[rem] = 0x80;
  const bitHi = Math.floor(len / 0x2000_0000);
  const bitLo = (len * 8) >>> 0;
  tail[tailLen - 8] = (bitHi >>> 24) & 0xff;
  tail[tailLen - 7] = (bitHi >>> 16) & 0xff;
  tail[tailLen - 6] = (bitHi >>> 8) & 0xff;
  tail[tailLen - 5] = bitHi & 0xff;
  tail[tailLen - 4] = (bitLo >>> 24) & 0xff;
  tail[tailLen - 3] = (bitLo >>> 16) & 0xff;
  tail[tailLen - 2] = (bitLo >>> 8) & 0xff;
  tail[tailLen - 1] = bitLo & 0xff;

  compressSha256Block(H, w, tail, 0);
  if (tailLen === 128) compressSha256Block(H, w, tail, 64);

  return hex32(H[0]!) + hex32(H[1]!) + hex32(H[2]!) + hex32(H[3]!) + hex32(H[4]!) + hex32(H[5]!) + hex32(H[6]!) + hex32(H[7]!);
}

/** 优先使用原生 Web Crypto，非安全上下文（如 HTTP IP）自动回退到纯 JS SHA-256。 */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (subtle) {
    const digest = await subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
    return toHex(new Uint8Array(digest));
  }
  return sha256HexSync(bytes);
}

export function toHex(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}

/**
 * 由文本得到稳定、短小的 id（两路 FNV-1a 32 位拼成约 64 位）。
 * 同一份 PSD 每次导入得到同样的节点/资源 id，Cocos 端据此更新同一个 Prefab。
 */
export function stableId(prefix: string, text: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ 0x5bd1e995;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    a = Math.imul(a ^ code, 0x01000193) >>> 0;
    b = Math.imul(b ^ code, 0x01000193 + 0x2c) >>> 0;
    b = (b ^ (b >>> 13)) >>> 0;
  }
  return `${prefix}${a.toString(36).padStart(7, "0")}${b.toString(36).padStart(7, "0")}`;
}
