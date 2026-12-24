import { encodePng } from "@cocos-ui-studio/psd-import";

export interface XmlNode {
  tag: string;
  attrs: Record<string, string>;
  text: string;
  children: XmlNode[];
}

export interface ParsedColor {
  hex: string;
  r: number;
  g: number;
  b: number;
  alpha: number;
}

export interface ShapeRgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

const NAMED_COLORS: Record<string, string> = {
  white: "#ffffff",
  black: "#000000",
  red: "#ff0000",
  green: "#008000",
  blue: "#0000ff",
  yellow: "#ffff00",
  cyan: "#00ffff",
  magenta: "#ff00ff",
  gray: "#808080",
  grey: "#808080",
};

const NAMED_ENTITIES: Record<string, string> = {
  lt: "<",
  gt: ">",
  amp: "&",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

export function escapeXml(value: string): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function unescapeXml(value: string): string {
  return String(value ?? "").replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (full, body: string) => {
    if (body.startsWith("#")) {
      const code = body[1] === "x" || body[1] === "X"
        ? Number.parseInt(body.slice(2), 16)
        : Number.parseInt(body.slice(1), 10);
      if (Number.isInteger(code) && code > 0 && code <= 0x10ffff) {
        return String.fromCodePoint(code);
      }
      return full;
    }
    return NAMED_ENTITIES[body] ?? full;
  });
}

function parseAttributes(raw: string): { attrs: Record<string, string>; selfClosing: boolean } {
  const attrs: Record<string, string> = {};
  const trimmed = raw.trimEnd();
  const selfClosing = trimmed.endsWith("/");
  const clean = selfClosing ? trimmed.slice(0, -1) : trimmed;
  const re = /([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(clean)) !== null) {
    const val = match[2] ?? match[3] ?? "";
    attrs[match[1]!] = unescapeXml(val);
  }
  return { attrs, selfClosing };
}

/** Lightweight zero-DOM XML parser supporting comments, CDATA, nested tags, and attributes. */
export function parseXml(xml: string): XmlNode | null {
  let src = String(xml ?? "").replace(/^\uFEFF/, "");
  src = src
    .replace(/<\?[\s\S]*?\?>/g, "")
    .replace(/<!DOCTYPE[\s\S]*?>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "");

  // Extract CDATA blocks with sentinel tokens so tag tokenizer never splits CDATA contents.
  const cdataChunks: string[] = [];
  src = src.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_m, body: string) => {
    const idx = cdataChunks.push(body) - 1;
    return `\u0000CDATA:${idx}\u0000`;
  });

  const restoreText = (chunk: string): string =>
    unescapeXml(chunk.replace(/\u0000CDATA:(\d+)\u0000/g, (_m, i: string) => cdataChunks[Number(i)] ?? ""));

  const stack: XmlNode[] = [];
  let root: XmlNode | null = null;
  let pos = 0;

  while (pos < src.length) {
    const lt = src.indexOf("<", pos);
    if (lt === -1) {
      const tail = restoreText(src.slice(pos));
      if (stack.length > 0 && tail) stack[stack.length - 1]!.text += tail;
      break;
    }
    if (lt > pos) {
      const txt = restoreText(src.slice(pos, lt));
      if (stack.length > 0 && txt) stack[stack.length - 1]!.text += txt;
    }

    // Find '>' outside quotes
    let gt = -1;
    let quote: string | null = null;
    for (let i = lt + 1; i < src.length; i += 1) {
      const ch = src[i]!;
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ">") {
        gt = i;
        break;
      }
    }
    if (gt === -1) break;

    const rawTag = src.slice(lt + 1, gt).trim();
    pos = gt + 1;
    if (!rawTag || rawTag.startsWith("!")) continue;

    if (rawTag.startsWith("/")) {
      const closeName = rawTag.slice(1).trim();
      for (let i = stack.length - 1; i >= 0; i -= 1) {
        if (stack[i]!.tag === closeName) {
          stack.length = i;
          break;
        }
      }
      continue;
    }

    const spaceMatch = /^([A-Za-z_:][\w:.-]*)([\s\S]*)$/.exec(rawTag);
    if (!spaceMatch) continue;
    const rawName = spaceMatch[1]!;
    const attrPart = spaceMatch[2] ?? "";
    const tag = rawName.endsWith("/") ? rawName.slice(0, -1) : rawName;
    const { attrs, selfClosing } = parseAttributes(rawName.endsWith("/") ? `/${attrPart}` : attrPart);

    const node: XmlNode = { tag, attrs, text: "", children: [] };
    if (stack.length > 0) {
      stack[stack.length - 1]!.children.push(node);
    } else if (!root) {
      root = node;
    }
    if (!selfClosing) {
      stack.push(node);
    }
  }

  return root;
}

export function findXmlChild(node: XmlNode, tag: string): XmlNode | undefined {
  return node.children.find((child) => child.tag === tag);
}

export function findXmlChildren(node: XmlNode, tag: string): XmlNode[] {
  return node.children.filter((child) => child.tag === tag);
}

/** Parse CSS / FairyGUI color string into strict `#rrggbb` + 0..1 alpha. 8-char `#AARRGGBB` uses FairyGUI alpha-first order. */
export function parseHexColor(raw?: string, fallback = "#ffffff"): ParsedColor {
  const input = String(raw ?? "").trim().toLowerCase();
  if (!input || input === "none" || input === "transparent") {
    if (!raw || input === "none" || input === "transparent") {
      const fb = parseHexColor(input ? "#000000" : fallback, "#ffffff");
      return input === "none" || input === "transparent" ? { ...fb, alpha: 0 } : fb;
    }
  }

  const named = NAMED_COLORS[input];
  if (named) return parseHexColor(named, fallback);

  const rgbaMatch = /^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)(?:\s*,\s*([0-9.]+%?))?\s*\)$/.exec(input);
  if (rgbaMatch) {
    const r = Math.max(0, Math.min(255, Math.round(Number(rgbaMatch[1]))));
    const g = Math.max(0, Math.min(255, Math.round(Number(rgbaMatch[2]))));
    const b = Math.max(0, Math.min(255, Math.round(Number(rgbaMatch[3]))));
    let alpha = 1;
    if (rgbaMatch[4] !== undefined) {
      alpha = rgbaMatch[4].endsWith("%") ? Number.parseFloat(rgbaMatch[4]) / 100 : Number(rgbaMatch[4]);
    }
    alpha = Math.max(0, Math.min(1, Number.isFinite(alpha) ? alpha : 1));
    const hex = `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
    return { hex, r, g, b, alpha };
  }

  const hexMatch = /^#?([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(input);
  if (hexMatch) {
    const digits = hexMatch[1]!;
    if (digits.length === 3) {
      const r = Number.parseInt(digits[0]! + digits[0]!, 16);
      const g = Number.parseInt(digits[1]! + digits[1]!, 16);
      const b = Number.parseInt(digits[2]! + digits[2]!, 16);
      return {
        hex: `#${digits[0]!}${digits[0]!}${digits[1]!}${digits[1]!}${digits[2]!}${digits[2]!}`,
        r,
        g,
        b,
        alpha: 1,
      };
    }
    if (digits.length === 8) {
      const a = Number.parseInt(digits.slice(0, 2), 16);
      const rgb = digits.slice(2);
      return {
        hex: `#${rgb}`,
        r: Number.parseInt(rgb.slice(0, 2), 16),
        g: Number.parseInt(rgb.slice(2, 4), 16),
        b: Number.parseInt(rgb.slice(4, 6), 16),
        alpha: a / 255,
      };
    }
    return {
      hex: `#${digits}`,
      r: Number.parseInt(digits.slice(0, 2), 16),
      g: Number.parseInt(digits.slice(2, 4), 16),
      b: Number.parseInt(digits.slice(4, 6), 16),
      alpha: 1,
    };
  }

  if (fallback !== raw) return parseHexColor(fallback, "#ffffff");
  return { hex: "#ffffff", r: 255, g: 255, b: 255, alpha: 1 };
}

export function normalizeZipPath(raw: string): string | null {
  const cleaned = raw.replaceAll("\\", "/").replace(/\/+/g, "/");
  if (!cleaned || cleaned.startsWith("/") || /^[A-Za-z]:/.test(cleaned)) return null;
  const parts = cleaned.split("/");
  if (parts.some((p) => !p || p === "." || p === "..")) return null;
  return cleaned;
}

export function looksLikeZipBytes(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 0x03 || bytes[2] === 0x05);
}

/** Read PNG header dimensions quickly without relying on DOM Image decoding. */
export function readPngDimensions(bytes: Uint8Array): { width: number; height: number } | undefined {
  if (bytes.byteLength < 24) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // 完整 PNG 签名及首个 13 字节的 IHDR 块头。
  if (view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a ||
      view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452) return undefined;
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  return width > 0 && height > 0 ? { width, height } : undefined;
}

/** Rasterize an anti-aliased rectangle / rounded-rect / ellipse to an RGBA PNG buffer. */
export async function rasterizeShapePng(opts: {
  kind: "rect" | "ellipse";
  width: number;
  height: number;
  fill?: ShapeRgba;
  stroke?: ShapeRgba & { width: number };
  radius?: number;
}): Promise<{ bytes: Uint8Array; width: number; height: number }> {
  const rawW = Math.max(1, opts.width);
  const rawH = Math.max(1, opts.height);
  const scale = Math.min(1, 512 / Math.max(rawW, rawH));
  const w = Math.max(1, Math.round(rawW * scale));
  const h = Math.max(1, Math.round(rawH * scale));
  const data = new Uint8Array(w * h * 4);

  const fillA = opts.fill ? Math.max(0, Math.min(1, opts.fill.a)) : 0;
  const strokeW = opts.stroke && opts.stroke.width > 0 && opts.stroke.a > 0 ? Math.max(0.75, opts.stroke.width * scale) : 0;
  const strokeA = opts.stroke ? Math.max(0, Math.min(1, opts.stroke.a)) : 0;
  const radius = Math.max(0, Math.min((opts.radius ?? 0) * scale, w / 2, h / 2));

  const cx = w / 2;
  const cy = h / 2;
  const rx = Math.max(0.5, w / 2 - 0.5);
  const ry = Math.max(0.5, h / 2 - 0.5);
  const hx = w / 2 - 0.5;
  const hy = h / 2 - 0.5;
  const cr = Math.min(radius, hx, hy);

  for (let y = 0; y < h; y += 1) {
    const py = y + 0.5;
    for (let x = 0; x < w; x += 1) {
      const px = x + 0.5;
      let dist: number;
      if (opts.kind === "ellipse") {
        const dx = px - cx;
        const dy = py - cy;
        const k0 = Math.hypot(dx / rx, dy / ry);
        const k1 = Math.hypot(dx / (rx * rx), dy / (ry * ry));
        dist = k1 > 1e-6 ? (k0 * (k0 - 1)) / k1 : -Math.min(rx, ry);
      } else {
        const dx = Math.abs(px - cx) - (hx - cr);
        const dy = Math.abs(py - cy) - (hy - cr);
        dist = Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - cr;
      }

      const outerCov = Math.max(0, Math.min(1, 0.5 - dist));
      if (outerCov <= 0) continue;

      let outR = 0;
      let outG = 0;
      let outB = 0;
      let outA = 0;

      if (strokeW > 0 && strokeA > 0) {
        const innerDist = dist + strokeW;
        const innerCov = Math.max(0, Math.min(1, 0.5 - innerDist));
        const ringCov = Math.max(0, outerCov - innerCov);
        const fA = innerCov * fillA;
        const sA = ringCov * strokeA;
        outA = sA + fA * (1 - sA);
        if (outA > 0) {
          outR = ((opts.stroke!.r * sA) + (opts.fill?.r ?? 0) * fA * (1 - sA)) / outA;
          outG = ((opts.stroke!.g * sA) + (opts.fill?.g ?? 0) * fA * (1 - sA)) / outA;
          outB = ((opts.stroke!.b * sA) + (opts.fill?.b ?? 0) * fA * (1 - sA)) / outA;
        }
      } else if (opts.fill && fillA > 0) {
        outA = outerCov * fillA;
        outR = opts.fill.r;
        outG = opts.fill.g;
        outB = opts.fill.b;
      }

      const idx = (y * w + x) * 4;
      data[idx] = Math.round(Math.max(0, Math.min(255, outR)));
      data[idx + 1] = Math.round(Math.max(0, Math.min(255, outG)));
      data[idx + 2] = Math.round(Math.max(0, Math.min(255, outB)));
      data[idx + 3] = Math.round(Math.max(0, Math.min(255, outA * 255)));
    }
  }

  const bytes = await encodePng({ width: w, height: h, data });
  return { bytes, width: w, height: h };
}
