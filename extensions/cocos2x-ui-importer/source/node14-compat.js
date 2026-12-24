'use strict';

// Polyfill Web Blob/Response/CompressionStream/DecompressionStream/crypto.subtle when missing (e.g. Cocos 2.4 Electron Node 14.16.0).
const crypto = require('crypto');
const zlib = require('zlib');

function toBuffer(parts) {
  const chunks = [];
  for (const part of parts || []) {
    if (part == null) continue;
    if (Buffer.isBuffer(part)) chunks.push(part);
    else if (part instanceof Uint8Array || ArrayBuffer.isView(part)) {
      chunks.push(Buffer.from(part.buffer, part.byteOffset, part.byteLength));
    } else if (part instanceof ArrayBuffer) {
      chunks.push(Buffer.from(part));
    } else if (part._buf) {
      chunks.push(part._buf);
    } else {
      chunks.push(Buffer.from(String(part), 'utf8'));
    }
  }
  return Buffer.concat(chunks);
}

function toArrayBuffer(buf) {
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

const ZLIB_TRANSFORMS = {
  compress: {
    deflate: zlib.deflateSync,
    'deflate-raw': zlib.deflateRawSync,
    gzip: zlib.gzipSync,
  },
  decompress: {
    deflate: zlib.inflateSync,
    'deflate-raw': zlib.inflateRawSync,
    gzip: zlib.gunzipSync,
  },
};

function makeStreamFactory(mode) {
  return class NodeZlibTransformStream {
    constructor(format) {
      const fn = ZLIB_TRANSFORMS[mode][String(format || '').toLowerCase()];
      if (!fn) throw new TypeError(`Unsupported ${mode} format: ${format}`);
      this._fn = fn;
    }
    _apply(buf) {
      return Promise.resolve(this._fn(buf));
    }
  };
}

class NodeCompatBlob {
  constructor(parts = [], options = {}) {
    this._buf = toBuffer(parts);
    this.type = String(options.type || '');
  }
  get size() {
    return this._buf.byteLength;
  }
  async arrayBuffer() {
    return toArrayBuffer(this._buf);
  }
  async text() {
    return this._buf.toString('utf8');
  }
  stream() {
    const buf = this._buf;
    return {
      pipeThrough(transform) {
        if (transform && typeof transform._apply === 'function') {
          return { _promise: transform._apply(buf) };
        }
        throw new TypeError('Unsupported stream transform in Node 14 compat mode');
      },
    };
  }
}

class NodeCompatResponse {
  constructor(body) {
    this._body = body;
  }
  async arrayBuffer() {
    const resolved = this._body && this._body._promise
      ? await this._body._promise
      : Buffer.isBuffer(this._body)
        ? this._body
        : toBuffer([this._body]);
    return toArrayBuffer(Buffer.isBuffer(resolved) ? resolved : Buffer.from(resolved));
  }
}

if (typeof globalThis.Blob === 'undefined') globalThis.Blob = NodeCompatBlob;
if (typeof globalThis.Response === 'undefined') globalThis.Response = NodeCompatResponse;
if (typeof globalThis.CompressionStream === 'undefined') globalThis.CompressionStream = makeStreamFactory('compress');
if (typeof globalThis.DecompressionStream === 'undefined') globalThis.DecompressionStream = makeStreamFactory('decompress');
if (typeof globalThis.crypto === 'undefined') globalThis.crypto = {};
if (!globalThis.crypto.subtle) {
  globalThis.crypto.subtle = {
    async digest(alg, data) {
      const name = String(typeof alg === 'string' ? alg : (alg && alg.name) || 'SHA-256').toLowerCase().replace(/[^a-z0-9]/g, '');
      const hash = crypto.createHash(name).update(toBuffer([data])).digest();
      return toArrayBuffer(hash);
    },
  };
}
if (typeof globalThis.crypto.getRandomValues !== 'function') {
  globalThis.crypto.getRandomValues = (arr) => crypto.randomFillSync(arr);
}

module.exports = { NodeCompatBlob, NodeCompatResponse, makeStreamFactory };
