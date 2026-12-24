import vm from "node:vm";

/**
 * 服务端 VFX 插件词法/语法级静态安全与 JSON 契约校验（零第三方运行时依赖，不在主进程执行任何生成代码）。
 */

export const ALLOWED_VFX_IMPORTS = new Set([
  "/sdk/core/math.js",
  "/sdk/core/bezier.js",
  "/sdk/core/timeline.js",
  "/sdk/core/ribbon.js",
  "/sdk/core/index-surface.js",
]);

export type VfxSafetyResult = {
  ok: boolean;
  issues: string[];
};

const FORBIDDEN_IDENTIFIERS = new Set([
  "eval",
  "Function",
  "AsyncFunction",
  "GeneratorFunction",
  "AsyncGeneratorFunction",
  "Proxy",
  "Reflect",
  "SharedArrayBuffer",
  "Atomics",
  "WebAssembly",
  "Worker",
  "SharedWorker",
  "ServiceWorker",
  "BroadcastChannel",
  "MessageChannel",
  "MessagePort",
  "XMLHttpRequest",
  "WebSocket",
  "WebSocketStream",
  "WebTransport",
  "RTCDataChannel",
  "RTCPeerConnection",
  "EventSource",
  "fetch",
  "window",
  "document",
  "globalThis",
  "self",
  "top",
  "parent",
  "frames",
  "location",
  "navigator",
  "localStorage",
  "sessionStorage",
  "indexedDB",
  "caches",
  "cookieStore",
  "importScripts",
  "postMessage",
  "process",
  "require",
  "Buffer",
  "Deno",
  "Bun",
  "child_process",
  "fs",
  "__proto__",
  "prototype",
  "constructor",
  "getPrototypeOf",
  "setPrototypeOf",
  "defineProperty",
  "defineProperties",
  "getOwnPropertyDescriptor",
  "getOwnPropertyDescriptors",
  "getOwnPropertyNames",
  "getOwnPropertySymbols",
  "FinalizationRegistry",
  "WeakRef",
  "JSON",
  "fromCharCode",
  "fromCodePoint",
  "atob",
  "btoa",
  "unescape",
  "decodeURI",
  "decodeURIComponent",
  "prepareStackTrace",
  "captureStackTrace",
]);

const FORBIDDEN_STRING_VALUES = new Set([
  "__proto__",
  "prototype",
  "constructor",
  "getPrototypeOf",
  "setPrototypeOf",
  "defineProperty",
  "defineProperties",
  "getOwnPropertyDescriptor",
  "getOwnPropertyDescriptors",
  "getOwnPropertyNames",
  "getOwnPropertySymbols",
  "child_process",
  "mainModule",
  "globalThis",
  "localStorage",
  "sessionStorage",
  "indexedDB",
  "cookieStore",
  "XMLHttpRequest",
  "WebSocket",
  "WebSocketStream",
  "WebTransport",
  "EventSource",
  "Function",
  "AsyncFunction",
  "GeneratorFunction",
  "eval",
  "process",
  "require",
  "fromCharCode",
  "fromCodePoint",
  "prepareStackTrace",
  "captureStackTrace",
]);

const REGEX_PRECEDING_KEYWORDS = new Set([
  "return",
  "throw",
  "case",
  "default",
  "extends",
  "break",
  "continue",
  "debugger",
  "delete",
  "void",
  "typeof",
  "instanceof",
  "in",
  "of",
  "new",
  "yield",
  "await",
  "else",
  "do",
]);

const CONTROL_PAREN_KEYWORDS = new Set(["if", "while", "for", "with"]);

const REGEX_PRECEDING_PUNCT = new Set([
  "(",
  "[",
  "{",
  "}",
  ",",
  ";",
  ":",
  "?",
  "=",
  "==",
  "===",
  "!=",
  "!==",
  "<",
  "<=",
  ">",
  ">=",
  "+",
  "-",
  "*",
  "/",
  "%",
  "**",
  "<<",
  ">>",
  ">>>",
  "&",
  "|",
  "^",
  "!",
  "~",
  "&&",
  "||",
  "??",
  "+=",
  "-=",
  "*=",
  "/=",
  "%=",
  "**=",
  "<<=",
  ">>=",
  ">>>=",
  "&=",
  "|=",
  "^=",
  "&&=",
  "||=",
  "??=",
  "=>",
  "...",
]);

type JsToken = {
  type: "ident" | "number" | "string" | "template" | "regex" | "punct";
  value: string;
  raw: string;
  start: number;
  end: number;
  braceDepth: number;
  hasUnicodeEscape?: boolean;
};

function isLineTerminator(ch: string): boolean {
  return ch === "\n" || ch === "\r" || ch === "\u2028" || ch === "\u2029";
}

function isIdentStart(code: number): boolean {
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95 || // _
    code === 36 || // $
    code >= 0x80
  );
}

function isIdentPart(code: number): boolean {
  return isIdentStart(code) || (code >= 48 && code <= 57);
}

function decodeJsEscapes(rawInner: string): string {
  return rawInner.replace(/\\(?:u\{([0-9a-fA-F]+)\}|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|(\r\n|[\s\S]))/g, (_m, uBrace, u4, x2, ch) => {
    if (uBrace !== undefined) {
      const cp = parseInt(uBrace, 16);
      return cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
    }
    if (u4 !== undefined) return String.fromCharCode(parseInt(u4, 16));
    if (x2 !== undefined) return String.fromCharCode(parseInt(x2, 16));
    if (ch === "n") return "\n";
    if (ch === "r") return "\r";
    if (ch === "t") return "\t";
    if (ch === "b") return "\b";
    if (ch === "f") return "\f";
    if (ch === "v") return "\v";
    if (ch === "0") return "\0";
    if (ch === "\r\n" || ch === "\n" || ch === "\r") return "";
    return ch ?? "";
  });
}

const MULTI_CHAR_PUNCT = [
  ">>>=",
  "===",
  "!==",
  ">>>",
  "<<=",
  ">>=",
  "**=",
  "&&=",
  "||=",
  "??=",
  "...",
  "=>",
  "==",
  "!=",
  "<=",
  ">=",
  "&&",
  "||",
  "??",
  "**",
  "<<",
  ">>",
  "++",
  "--",
  "+=",
  "-=",
  "*=",
  "/=",
  "%=",
  "&=",
  "|=",
  "^=",
  "?.",
];

/**
 * 完整词法扫描器：精确处理行/块注释、单双引号字符串、嵌套模板字符串 `${...}`、
 * 正则字面量 `/pattern/flags`（含 `[...]` 字符类防引号错位）以及 `\uXXXX` 转义标识符。
 */
function tokenizeJsModule(code: string): { tokens: JsToken[]; errors: string[] } {
  const tokens: JsToken[] = [];
  const errors: string[] = [];
  const len = code.length;
  let i = 0;
  let braceDepth = 0;

  // Track paren matching so `if (a) /re/` knows `)` closed a control header and `/` starts a regex
  const parenStack: Array<{ isControl: boolean }> = [];
  let lastClosedControlParen = false;

  const canStartRegex = (): boolean => {
    if (tokens.length === 0) return true;
    const prev = tokens[tokens.length - 1]!;
    if (prev.type === "punct") {
      if (prev.value === ")") return lastClosedControlParen;
      return REGEX_PRECEDING_PUNCT.has(prev.value);
    }
    if (prev.type === "ident") {
      return REGEX_PRECEDING_KEYWORDS.has(prev.value);
    }
    // Top-level `import "..." \n /re/` or `import ... from "..." \n /re/` (ASI after module specifier)
    if (prev.type === "string" && prev.braceDepth === 0) {
      const beforePrev = tokens[tokens.length - 2];
      if (beforePrev?.type === "ident" && (beforePrev.value === "import" || beforePrev.value === "from")) {
        const between = code.slice(prev.end, i);
        if (/[\r\n\u2028\u2029]/.test(between)) return true;
      }
    }
    return false;
  };

  const scanString = (quote: string): void => {
    const start = i;
    i++; // skip opening quote
    while (i < len) {
      const ch = code[i]!;
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === quote) {
        i++;
        const raw = code.slice(start, i);
        const decoded = decodeJsEscapes(raw.slice(1, -1));
        tokens.push({ type: "string", value: decoded, raw, start, end: i, braceDepth });
        lastClosedControlParen = false;
        return;
      }
      if (ch === "\n" || ch === "\r") {
        errors.push("Unterminated string literal");
        return;
      }
      i++;
    }
    errors.push("Unterminated string literal");
  };

  const scanTemplate = (): void => {
    let segStart = i;
    i++; // skip `
    while (i < len) {
      const ch = code[i]!;
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === "`") {
        i++;
        const raw = code.slice(segStart, i);
        const inner = raw.slice(1, -1);
        tokens.push({ type: "template", value: decodeJsEscapes(inner), raw, start: segStart, end: i, braceDepth });
        lastClosedControlParen = false;
        return;
      }
      if (ch === "$" && code[i + 1] === "{") {
        const rawHead = code.slice(segStart, i + 2);
        tokens.push({
          type: "template",
          value: decodeJsEscapes(rawHead.slice(1, -2)),
          raw: rawHead,
          start: segStart,
          end: i + 2,
          braceDepth,
        });
        tokens.push({ type: "punct", value: "(", raw: "${", start: i, end: i + 2, braceDepth });
        parenStack.push({ isControl: false });
        lastClosedControlParen = false;
        i += 2;

        const targetBraceDepth = braceDepth;
        braceDepth++;
        while (i < len && braceDepth > targetBraceDepth) {
          if (code[i] === "}" && braceDepth === targetBraceDepth + 1) {
            braceDepth--;
            parenStack.pop();
            tokens.push({ type: "punct", value: ")", raw: "}", start: i, end: i + 1, braceDepth });
            lastClosedControlParen = false;
            segStart = i; // treat `}` as opening of next template quasi
            i++;
            break;
          }
          scanStep();
          if (errors.length > 0) return;
        }
        continue;
      }
      i++;
    }
    errors.push("Unterminated template literal");
  };

  const scanRegex = (): void => {
    const start = i;
    i++; // skip leading /
    let inCharClass = false;
    while (i < len) {
      const ch = code[i]!;
      if (isLineTerminator(ch)) {
        errors.push("Unterminated regular expression literal");
        return;
      }
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === "[") {
        inCharClass = true;
        i++;
        continue;
      }
      if (ch === "]" && inCharClass) {
        inCharClass = false;
        i++;
        continue;
      }
      if (ch === "/" && !inCharClass) {
        i++;
        while (i < len && /[a-zA-Z]/.test(code[i]!)) i++;
        const raw = code.slice(start, i);
        tokens.push({ type: "regex", value: raw, raw, start, end: i, braceDepth });
        lastClosedControlParen = false;
        return;
      }
      i++;
    }
    errors.push("Unterminated regular expression literal");
  };

  const scanStep = (): void => {
    const ch = code[i]!;
    const c0 = code.charCodeAt(i);

    // Whitespace
    if (ch === " " || ch === "\t" || ch === "\v" || ch === "\f" || ch === "\u00a0" || ch === "\ufeff" || isLineTerminator(ch)) {
      i++;
      return;
    }

    // Line comment
    if (ch === "/" && code[i + 1] === "/") {
      i += 2;
      while (i < len && !isLineTerminator(code[i]!)) i++;
      return;
    }

    // Block comment
    if (ch === "/" && code[i + 1] === "*") {
      i += 2;
      while (i < len && !(code[i] === "*" && code[i + 1] === "/")) i++;
      if (i >= len) {
        errors.push("Unterminated block comment");
        return;
      }
      i += 2;
      return;
    }

    // Strings & Templates
    if (ch === "'" || ch === '"') {
      scanString(ch);
      return;
    }
    if (ch === "`") {
      scanTemplate();
      return;
    }

    // Regex literal vs `/` or `/=`
    if (ch === "/" && canStartRegex()) {
      scanRegex();
      return;
    }

    // Numeric literal
    if ((c0 >= 48 && c0 <= 57) || (ch === "." && i + 1 < len && code.charCodeAt(i + 1) >= 48 && code.charCodeAt(i + 1) <= 57)) {
      const start = i;
      i++;
      while (i < len) {
        const cc = code[i]!;
        if ((cc === "e" || cc === "E") && (code[i + 1] === "+" || code[i + 1] === "-")) {
          i += 2;
          continue;
        }
        if (/[0-9a-fA-FxXoObBn_.]/.test(cc)) {
          i++;
          continue;
        }
        break;
      }
      const raw = code.slice(start, i);
      tokens.push({ type: "number", value: raw, raw, start, end: i, braceDepth });
      lastClosedControlParen = false;
      return;
    }

    // Identifier or unicode-escaped identifier
    if (isIdentStart(c0) || (ch === "\\" && code[i + 1] === "u")) {
      const start = i;
      let hasUnicodeEscape = false;
      while (i < len) {
        if (code[i] === "\\" && code[i + 1] === "u") {
          hasUnicodeEscape = true;
          if (code[i + 2] === "{") {
            const close = code.indexOf("}", i + 3);
            if (close < 0) {
              errors.push("Invalid unicode escape in identifier");
              return;
            }
            i = close + 1;
          } else {
            i += 6;
          }
          continue;
        }
        if (isIdentPart(code.charCodeAt(i))) {
          i++;
          continue;
        }
        break;
      }
      const raw = code.slice(start, i);
      const decoded = hasUnicodeEscape ? decodeJsEscapes(raw) : raw;
      tokens.push({ type: "ident", value: decoded, raw, start, end: i, braceDepth, hasUnicodeEscape });
      lastClosedControlParen = false;
      return;
    }

    // Multi-char punctuation
    for (const p of MULTI_CHAR_PUNCT) {
      if (code.startsWith(p, i)) {
        tokens.push({ type: "punct", value: p, raw: p, start: i, end: i + p.length, braceDepth });
        i += p.length;
        lastClosedControlParen = false;
        return;
      }
    }

    // Single-char punctuation
    const start = i;
    i++;
    if (ch === "{") {
      tokens.push({ type: "punct", value: ch, raw: ch, start, end: i, braceDepth });
      braceDepth++;
      lastClosedControlParen = false;
      return;
    }
    if (ch === "}") {
      braceDepth = Math.max(0, braceDepth - 1);
      tokens.push({ type: "punct", value: ch, raw: ch, start, end: i, braceDepth });
      lastClosedControlParen = false;
      return;
    }
    if (ch === "(") {
      const prev = tokens[tokens.length - 1];
      const prev2 = tokens[tokens.length - 2];
      const isControl = Boolean(
        prev &&
          prev.type === "ident" &&
          (CONTROL_PAREN_KEYWORDS.has(prev.value) || (prev.value === "await" && prev2?.type === "ident" && prev2.value === "for")),
      );
      parenStack.push({ isControl });
      tokens.push({ type: "punct", value: ch, raw: ch, start, end: i, braceDepth });
      lastClosedControlParen = false;
      return;
    }
    if (ch === ")") {
      const popped = parenStack.pop();
      lastClosedControlParen = Boolean(popped?.isControl);
      tokens.push({ type: "punct", value: ch, raw: ch, start, end: i, braceDepth });
      return;
    }

    tokens.push({ type: "punct", value: ch, raw: ch, start, end: i, braceDepth });
    lastClosedControlParen = false;
  };

  while (i < len && errors.length === 0) {
    scanStep();
  }
  if (braceDepth !== 0 && errors.length === 0) {
    errors.push("Unbalanced braces in module");
  }
  return { tokens, errors };
}

type ImportRewrite = {
  start: number;
  end: number;
  replacement: string;
};

function parseImportsAndExports(
  code: string,
  tokens: JsToken[],
): { issues: string[]; hasExportDefault: boolean; rewrites: ImportRewrite[] } {
  const issues: string[] = [];
  const rewrites: ImportRewrite[] = [];
  let hasExportDefault = false;

  for (let idx = 0; idx < tokens.length; idx++) {
    const tok = tokens[idx]!;
    if (tok.type === "ident" && tok.value === "import") {
      const next = tokens[idx + 1];
      if (!next) {
        issues.push("Incomplete import statement");
        break;
      }
      if (next.type === "punct" && (next.value === "(" || next.value === ".")) {
        issues.push("dynamic import() and import.meta are forbidden");
        continue;
      }
      if (tok.braceDepth !== 0) {
        issues.push("import declaration must be at top level");
        continue;
      }

      // Bare side-effect import: `import "/sdk/core/math.js"`
      if (next.type === "string") {
        const spec = next.value;
        if (!ALLOWED_VFX_IMPORTS.has(spec)) {
          issues.push(`Disallowed import "${spec}". Only /sdk/core/{math,bezier,timeline,ribbon,index-surface}.js are permitted.`);
        }
        let endIdx = idx + 1;
        if (tokens[endIdx + 1]?.type === "punct" && tokens[endIdx + 1]?.value === ";") endIdx++;
        rewrites.push({
          start: tok.start,
          end: tokens[endIdx]!.end,
          replacement: `void __sdk[${JSON.stringify(spec)}];`,
        });
        idx = endIdx;
        continue;
      }

      // Scan import clause until `from <string>`
      let k = idx + 1;
      while (k < tokens.length && !(tokens[k]!.type === "ident" && tokens[k]!.value === "from")) {
        if (tokens[k]!.type === "punct" && tokens[k]!.value === ";") break;
        k++;
      }
      const fromTok = tokens[k];
      const specTok = tokens[k + 1];
      if (!fromTok || fromTok.type !== "ident" || fromTok.value !== "from" || !specTok || specTok.type !== "string") {
        issues.push("Malformed static import declaration");
        continue;
      }
      const spec = specTok.value;
      if (!ALLOWED_VFX_IMPORTS.has(spec)) {
        issues.push(`Disallowed import "${spec}". Only /sdk/core/{math,bezier,timeline,ribbon,index-surface}.js are permitted.`);
      }

      const clauseRaw = code.slice(tok.end, fromTok.start).trim();
      let endIdx = k + 1;
      if (tokens[endIdx + 1]?.type === "punct" && tokens[endIdx + 1]?.value === ";") endIdx++;

      // Convert ESM import clause to `const ... = __sdk[spec]`
      let replacement = "";
      const nsMatch = /^\*\s*as\s+([A-Za-z_$][\w$]*)$/.exec(clauseRaw);
      if (nsMatch) {
        replacement = `const ${nsMatch[1]} = __sdk[${JSON.stringify(spec)}];`;
      } else if (clauseRaw.startsWith("{") && clauseRaw.endsWith("}")) {
        const destructured = clauseRaw.replace(/\bas\b/g, ":");
        replacement = `const ${destructured} = __sdk[${JSON.stringify(spec)}];`;
      } else {
        const commaIdx = clauseRaw.indexOf(",");
        if (commaIdx < 0) {
          replacement = `const ${clauseRaw} = __sdk[${JSON.stringify(spec)}].default;`;
        } else {
          const defIdent = clauseRaw.slice(0, commaIdx).trim();
          const rest = clauseRaw.slice(commaIdx + 1).trim();
          const restNs = /^\*\s*as\s+([A-Za-z_$][\w$]*)$/.exec(rest);
          if (restNs) {
            replacement = `const ${defIdent} = __sdk[${JSON.stringify(spec)}].default; const ${restNs[1]} = __sdk[${JSON.stringify(spec)}];`;
          } else {
            replacement = `const ${defIdent} = __sdk[${JSON.stringify(spec)}].default; const ${rest.replace(/\bas\b/g, ":")} = __sdk[${JSON.stringify(spec)}];`;
          }
        }
      }
      rewrites.push({ start: tok.start, end: tokens[endIdx]!.end, replacement });
      idx = endIdx;
      continue;
    }

    if (tok.type === "ident" && tok.value === "export") {
      if (tok.braceDepth !== 0) {
        issues.push("export declaration must be at top level");
        continue;
      }
      const next = tokens[idx + 1];
      if (!next) {
        issues.push("Incomplete export declaration");
        break;
      }
      if (next.type === "ident" && next.value === "default") {
        hasExportDefault = true;
        rewrites.push({ start: tok.start, end: next.end, replacement: "__exports.default =" });
        idx += 1;
        continue;
      }
      // Check for `export ... from "..."` or `export * from "..."`
      let k = idx + 1;
      let sawBrace = 0;
      while (k < tokens.length) {
        const t = tokens[k]!;
        if (t.type === "punct" && t.value === "{") sawBrace++;
        else if (t.type === "punct" && t.value === "}") {
          sawBrace--;
          if (sawBrace <= 0) {
            if (tokens[k + 1]?.type === "ident" && tokens[k + 1]?.value === "from") {
              k = k + 1;
            }
            break;
          }
        } else if (sawBrace === 0 && t.type === "ident" && (t.value === "const" || t.value === "let" || t.value === "var" || t.value === "function" || t.value === "class")) {
          break;
        } else if (sawBrace === 0 && t.type === "ident" && t.value === "from") {
          break;
        } else if (sawBrace === 0 && t.type === "punct" && t.value === ";") {
          break;
        }
        k++;
      }
      if (tokens[k]?.type === "ident" && tokens[k]?.value === "from") {
        const specTok = tokens[k + 1];
        const spec = specTok?.type === "string" ? specTok.value : "";
        if (!ALLOWED_VFX_IMPORTS.has(spec)) {
          issues.push(`Disallowed re-export "${spec}"`);
        }
        issues.push("Re-export from statements are forbidden in VFX plugins");
      } else if (next.type === "ident" && (next.value === "const" || next.value === "let" || next.value === "var" || next.value === "function" || next.value === "class")) {
        rewrites.push({ start: tok.start, end: tok.end, replacement: "" });
      } else {
        issues.push("Unsupported export syntax; use `export default { ... }`");
      }
    }
  }

  return { issues, hasExportDefault, rewrites };
}

/** 将已通过安全检查的 ESM 插件源码重写为可在无标志 `node:vm` Script 中执行的脚本体。 */
export function transpileValidatedVfxModule(code: string): string {
  const normalized = normalizeVfxImports(code);
  const { tokens, errors } = tokenizeJsModule(normalized);
  if (errors.length > 0) {
    throw new Error(errors.join("; "));
  }
  const { issues, rewrites } = parseImportsAndExports(normalized, tokens);
  if (issues.length > 0) {
    throw new Error(issues.join("; "));
  }
  const sorted = [...rewrites].sort((a, b) => b.start - a.start);
  let out = normalized;
  for (const rw of sorted) {
    out = out.slice(0, rw.start) + rw.replacement + out.slice(rw.end);
  }
  return out;
}

/** 从 Markdown 代码块或裸文本中提取代码或 JSON。 */
export function extractCodeOrJsonBlock(text: string): string {
  const s = String(text || "").trim();
  const blocks = [...s.matchAll(/```(?:js|javascript|mjs|json)?\s*\r?\n([\s\S]*?)```/gi)];
  if (blocks.length > 0) {
    blocks.sort((a, b) => (b[1]?.length ?? 0) - (a[1]?.length ?? 0));
    return (blocks[0]?.[1] ?? "").trim();
  }
  const openOnly = s.match(/^```(?:js|javascript|mjs|json)?\s*\r?\n([\s\S]*)$/i);
  return (openOnly ? (openOnly[1] ?? "") : s).trim();
}

/** 将 `../../sdk/core/<x>.js`、`../../core/<x>.js` 归一化为 `/sdk/core/<x>.js`。 */
export function normalizeVfxImports(code: string): string {
  return code.replace(
    /(from\s*["']|import\s*["'])(?:\.\.\/\.\.\/sdk\/core\/|\.\.\/\.\.\/core\/|\/sdk\/core\/)([a-zA-Z0-9_-]+\.js)(["'])/g,
    "$1/sdk/core/$2$3",
  );
}

/** 静态安全门禁：长度、完整词法/语法扫描、白名单 import、危险全局/反射/字符串下标扫描、V8 语法编译校验、契约方法校验。 */
export function staticVfxSafetyCheck(code: string, kind: string, customAudio = false): VfxSafetyResult {
  const issues: string[] = [];
  if (typeof code !== "string" || code.length < 40) {
    return { ok: false, issues: ["Generated code is empty or too short (<40 chars)"] };
  }
  if (code.length > 32000) {
    return { ok: false, issues: ["Generated code exceeds 32000 char safety limit"] };
  }

  const { tokens, errors } = tokenizeJsModule(code);
  if (errors.length > 0) {
    return { ok: false, issues: errors };
  }

  // 1. 严格基于词法 Token 流校验全部 import / export（无空格 `import{x}from"..."` 亦无处遁形）
  const impCheck = parseImportsAndExports(code, tokens);
  for (const issue of impCheck.issues) {
    if (!issues.includes(issue)) issues.push(issue);
  }
  if (!impCheck.hasExportDefault) {
    issues.push("Code must contain top-level `export default { ... }`");
  }

  // 2. 检查所有标识符、Unicode 转义、Math.random、字符串字面量与计算属性访问 `obj["..."]`
  const foundForbidden = new Set<string>();
  const methodNames = new Set<string>();

  for (let idx = 0; idx < tokens.length; idx++) {
    const tok = tokens[idx]!;

    if (tok.type === "ident") {
      if (tok.hasUnicodeEscape) {
        issues.push(`Unicode escape in identifier "${tok.raw}" is forbidden`);
      }
      if (FORBIDDEN_IDENTIFIERS.has(tok.value)) {
        foundForbidden.add(tok.value);
      }
      // Math.random check
      if (
        tok.value === "Math" &&
        tokens[idx + 1]?.type === "punct" &&
        (tokens[idx + 1]?.value === "." || tokens[idx + 1]?.value === "?.") &&
        tokens[idx + 2]?.type === "ident" &&
        tokens[idx + 2]?.value === "random"
      ) {
        issues.push("Math.random() is forbidden; use mulberry32 or hash2");
      }
      // Track object method / property definitions (`draw(...)` or `draw: ...`)
      const next = tokens[idx + 1];
      if (next?.type === "punct" && (next.value === "(" || next.value === ":")) {
        methodNames.add(tok.value);
      }
    }

    if (tok.type === "regex") {
      issues.push("Regular expression literals are forbidden in VFX plugins");
    }

    if (tok.type === "string" || tok.type === "template") {
      if (FORBIDDEN_STRING_VALUES.has(tok.value)) {
        issues.push(`Forbidden reflection/escape string literal "${tok.value}"`);
      }
    }

    // Forbid computed property/method/destructuring keys `{ [expr]: ... }` & string/template subscripts `obj["prop"]`
    if (tok.type === "punct" && tok.value === "[") {
      const prev = tokens[idx - 1];
      let depth = 1;
      let j = idx + 1;
      let hasStringInside = false;
      while (j < tokens.length && depth > 0) {
        const inner = tokens[j]!;
        if (inner.type === "punct" && inner.value === "[") depth++;
        else if (inner.type === "punct" && inner.value === "]") depth--;
        else if (depth > 0 && (inner.type === "string" || inner.type === "template")) {
          hasStringInside = true;
        }
        j++;
      }
      const afterBracket = tokens[j];
      const mayBePropertyKeyPrefix =
        prev !== undefined &&
        ((prev.type === "punct" && (prev.value === "{" || prev.value === "," || prev.value === ";" || prev.value === "*")) ||
          (prev.type === "ident" && (prev.value === "static" || prev.value === "async" || prev.value === "get" || prev.value === "set")));
      if (mayBePropertyKeyPrefix && afterBracket?.type === "punct" && (afterBracket.value === ":" || afterBracket.value === "(")) {
        issues.push("Computed property/method/destructuring keys `[expr]` are forbidden");
      }

      const isMemberSubscript =
        prev !== undefined &&
        ((prev.type === "ident" && !REGEX_PRECEDING_KEYWORDS.has(prev.value)) ||
          prev.type === "string" ||
          prev.type === "template" ||
          (prev.type === "punct" && (prev.value === ")" || prev.value === "]" || prev.value === "}" || prev.value === "?.")));
      if (isMemberSubscript && hasStringInside) {
        issues.push("String-based computed property access `obj[...]` is forbidden; use dot access or numeric array indexing");
      }
    }
  }

  for (const token of foundForbidden) {
    issues.push(`Forbidden identifier "${token}"`);
  }

  // 3. 契约方法校验
  if (kind === "body") {
    if (!methodNames.has("draw")) issues.push("body plugin must implement `draw(surf, t)`");
  } else if (kind === "texture") {
    if (!methodNames.has("sample")) issues.push("texture plugin must implement `sample(ctx)`");
    if (!methodNames.has("timeline")) issues.push("texture plugin must implement `timeline(life, revealFrac)`");
  } else if (kind === "trait") {
    if (!methodNames.has("apply")) issues.push("trait plugin must implement `apply(surf, ctx, params)`");
  } else if (kind === "element") {
    if (!methodNames.has("decorate")) issues.push("element plugin must implement `decorate(surf, pts, ctx)`");
  }

  if (customAudio && !methodNames.has("audioFx")) {
    issues.push("customAudio is enabled: plugin must implement `audioFx(L, R, ctx)`");
  }

  // 4. 使用 V8 双重字节码编译校验：
  //    (a) 编译重写后的真实模块，确保语法合法；
  //    (b) 将词法扫描识别出的全部字符串/模板字面量替换为 "(" 后再次编译——若词法器曾因任何边缘语法把双正则误判为字符串，
  //        注入的未闭合 "(" 必然使 V8 正则解析器立即抛出 Unterminated group SyntaxError（零依赖同构边界证明）。
  if (issues.length === 0) {
    try {
      const transpiled = transpileValidatedVfxModule(code);
      new vm.Script(`(function(__sdk, __exports) {\n"use strict";\n${transpiled}\n})`, { filename: "vfx-plugin-check.js" });

      const probeEdits: ImportRewrite[] = [...impCheck.rewrites];
      const overlapsImport = (s: number, e: number) => impCheck.rewrites.some((rw) => s < rw.end && e > rw.start);
      for (const tok of tokens) {
        if (overlapsImport(tok.start, tok.end)) continue;
        if (tok.type === "string") {
          probeEdits.push({ start: tok.start, end: tok.end, replacement: '"("' });
        } else if (tok.type === "template") {
          const openCh = tok.raw[0]!; // ` or }
          const closeStr = tok.raw.endsWith("${") ? "${" : "`";
          probeEdits.push({ start: tok.start, end: tok.end, replacement: `${openCh}(${closeStr}` });
        }
      }
      probeEdits.sort((a, b) => b.start - a.start);
      let perturbed = code;
      for (const ed of probeEdits) {
        perturbed = perturbed.slice(0, ed.start) + ed.replacement + perturbed.slice(ed.end);
      }
      new vm.Script(`(function(__sdk, __exports) {\n"use strict";\n${perturbed}\n})`, { filename: "vfx-plugin-probe.js" });
    } catch (err) {
      issues.push(`JavaScript syntax error: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return { ok: issues.length === 0, issues };
}

/* ---------------- JSON 配置校验与色板亮度排序 ---------------- */

const HEX6_RE = /^#[0-9a-f]{6}$/i;

function relativeLuminance(hex: string): number {
  const r8 = parseInt(hex.slice(1, 3), 16) / 255;
  const g8 = parseInt(hex.slice(3, 5), 16) / 255;
  const b8 = parseInt(hex.slice(5, 7), 16) / 255;
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r8) + 0.7152 * lin(g8) + 0.0722 * lin(b8);
}

export type PaletteData = {
  id?: string;
  type: "palette";
  name: string;
  description: string;
  colors: [string, string, string, string, string, string, string];
  custom: true;
  aiGenerated?: boolean;
};

export function validatePaletteJson(raw: unknown, id?: string): PaletteData {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("Palette payload must be a JSON object");
  }
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.colors) || obj.colors.length !== 7) {
    throw new Error("Palette colors must be an array of exactly 7 #rrggbb hex strings");
  }
  const normalized = obj.colors.map((item) => {
    if (typeof item !== "string" || !HEX6_RE.test(item.trim())) {
      throw new Error(`Invalid hex color: ${String(item)}`);
    }
    return item.trim().toLowerCase();
  });
  // 按相对亮度从暗到亮自动排序，确保 7 阶明度单调递增
  const sorted = [...normalized].sort((a, b) => relativeLuminance(a) - relativeLuminance(b));
  const lums = sorted.map(relativeLuminance);
  if (lums[6]! - lums[0]! <= 0.01) {
    throw new Error("Palette colors must span distinct luminance levels from dark rim to bright core");
  }
  const name = typeof obj.name === "string" && obj.name.trim() ? obj.name.trim().slice(0, 40) : "自定义色板";
  const description = typeof obj.description === "string" ? obj.description.trim().slice(0, 120) : "";
  return {
    ...(id ? { id } : {}),
    type: "palette",
    name,
    description,
    colors: sorted as PaletteData["colors"],
    custom: true,
  };
}

export const PROJECTILE_SHAPES = ["orb", "arrow", "bolt", "shard"] as const;
export const PROJECTILE_PATHS = ["arc", "linear", "wave", "curve"] as const;
export const PROJECTILE_EASINGS = ["linear", "accel", "easeOut", "easeInOut"] as const;

export type ProjectileCfgData = {
  id?: string;
  type: "projectile_cfg";
  name: string;
  shape: (typeof PROJECTILE_SHAPES)[number];
  path: (typeof PROJECTILE_PATHS)[number];
  easing: (typeof PROJECTILE_EASINGS)[number];
  arcHeight: number;
  waveAmp: number;
  waveCycles: number;
  frameStart: number;
  frameEnd: number;
  headRadius: number;
  trailLen: number;
};

function finiteNum(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === "number" && Number.isFinite(value) ? value : fallback;
  return Math.max(min, Math.min(max, n));
}

export function validateProjectileCfgJson(raw: unknown, id?: string): ProjectileCfgData {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("projectile_cfg must be a JSON object");
  }
  const obj = raw as Record<string, unknown>;
  const shape = typeof obj.shape === "string" && (PROJECTILE_SHAPES as readonly string[]).includes(obj.shape) ? (obj.shape as ProjectileCfgData["shape"]) : null;
  const path = typeof obj.path === "string" && (PROJECTILE_PATHS as readonly string[]).includes(obj.path) ? (obj.path as ProjectileCfgData["path"]) : null;
  const easing = typeof obj.easing === "string" && (PROJECTILE_EASINGS as readonly string[]).includes(obj.easing) ? (obj.easing as ProjectileCfgData["easing"]) : null;
  if (!shape) throw new Error(`Invalid projectile shape: ${String(obj.shape)}`);
  if (!path) throw new Error(`Invalid projectile path: ${String(obj.path)}`);
  if (!easing) throw new Error(`Invalid projectile easing: ${String(obj.easing)}`);
  const frameStart = Math.round(finiteNum(obj.frameStart, 1, 0, 120));
  const frameEnd = Math.max(frameStart + 1, Math.round(finiteNum(obj.frameEnd, 15, 1, 240)));
  const name = typeof obj.name === "string" && obj.name.trim() ? obj.name.trim().slice(0, 60) : "自定义投射物";
  return {
    ...(id ? { id } : {}),
    type: "projectile_cfg",
    name,
    shape,
    path,
    easing,
    arcHeight: Math.round(finiteNum(obj.arcHeight, 16, -64, 64) * 100) / 100,
    waveAmp: Math.round(finiteNum(obj.waveAmp, 10, 0, 48) * 100) / 100,
    waveCycles: Math.round(finiteNum(obj.waveCycles, 2, 0, 12) * 100) / 100,
    frameStart,
    frameEnd,
    headRadius: Math.round(finiteNum(obj.headRadius, 6, 1, 32) * 100) / 100,
    trailLen: Math.round(finiteNum(obj.trailLen, 0.45, 0, 1) * 1000) / 1000,
  };
}

export const EMITTER_PATTERNS = ["shield", "orbit", "rise", "frost", "heal"] as const;

export type EmitterCfgData = {
  id?: string;
  type: "emitter_cfg";
  name: string;
  pattern: (typeof EMITTER_PATTERNS)[number];
  count: number;
  radius: number;
  squash: number;
  cycles: number;
  size: number;
};

export function validateEmitterCfgJson(raw: unknown, id?: string): EmitterCfgData {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("emitter_cfg must be a JSON object");
  }
  const obj = raw as Record<string, unknown>;
  const pattern = typeof obj.pattern === "string" && (EMITTER_PATTERNS as readonly string[]).includes(obj.pattern) ? (obj.pattern as EmitterCfgData["pattern"]) : null;
  if (!pattern) throw new Error(`Invalid emitter pattern: ${String(obj.pattern)}`);
  const name = typeof obj.name === "string" && obj.name.trim() ? obj.name.trim().slice(0, 60) : "自定义循环发射器";
  return {
    ...(id ? { id } : {}),
    type: "emitter_cfg",
    name,
    pattern,
    count: Math.round(finiteNum(obj.count, 14, 1, 64)),
    radius: Math.round(finiteNum(obj.radius, 26, 4, 64) * 100) / 100,
    squash: Math.round(finiteNum(obj.squash, 0.45, 0.1, 2) * 100) / 100,
    cycles: Math.round(finiteNum(obj.cycles, 1, 1, 8)),
    size: Math.round(finiteNum(obj.size, 2.4, 0.5, 12) * 100) / 100,
  };
}
