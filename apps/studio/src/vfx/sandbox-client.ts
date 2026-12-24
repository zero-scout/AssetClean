// sdk-worker-bundle（~302 KB）改为按需动态加载，避免静态打入 SkillVfxForge 主分包（AUDIT-P2-15）
let workerBundlePromise: Promise<typeof import("./sdk/sdk-worker-bundle")> | null = null;
function loadSdkWorkerBundle() {
  workerBundlePromise ??= import("./sdk/sdk-worker-bundle");
  return workerBundlePromise;
}

export interface SandboxVerifyInput {
  code: string;
  kind: "body" | "texture" | "trait" | "element";
  customAudio?: boolean;
  timeoutMs?: number;
}

export interface SandboxVerifyMeta {
  id: string;
  type: string;
  name: string;
  description?: string;
  archetype?: string;
  durationSec?: number;
  stage?: string;
  audioKit?: string;
  audio?: Record<string, unknown>;
  params?: Record<string, unknown>;
  hasCustomAudio?: boolean;
  audioPeak?: number;
  maxPixels?: number;
}

export interface SandboxVerifyResult {
  ok: boolean;
  meta?: SandboxVerifyMeta;
  error?: string;
}

export interface SandboxBakeInput {
  project: Record<string, unknown>;
  customPalettes?: unknown[];
  customShapes?: unknown[];
  customJsAssets?: Array<{ kind: string; id: string; code: string }>;
  includeAudio?: boolean;
  timeoutMs?: number;
}

export interface SandboxBakeResult {
  width: number;
  height: number;
  frameCount: number;
  fps: number;
  frames: Array<{ front: Uint8ClampedArray; back: Uint8ClampedArray }>;
  telemetry?: unknown[];
  audio?: {
    left: Float32Array;
    right: Float32Array;
    sampleRate: number;
    durationSec: number;
  };
  /** 诊断字段：本次烘焙是否命中同 pluginSetHash 预热沙箱 Worker。 */
  warmHit?: boolean;
  /** 诊断字段：本次烘焙绑定的规范化自定义插件集合 SHA-256 哈希。 */
  pluginSetHash?: string;
}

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

const SHA256_W = new Uint32Array(64);
const UTF8_ENCODER = new TextEncoder();

/** 同步纯 JS SHA-256（兼容 HTTP 非安全上下文与 Node/Browser，零外部依赖）。 */
function sha256HexSync(input: string): string {
  const bytes = UTF8_ENCODER.encode(input);
  const len = bytes.length;
  const totalLen = ((len + 9 + 63) >> 6) << 6;
  const padded = new Uint8Array(totalLen);
  padded.set(bytes, 0);
  padded[len] = 0x80;
  const view = new DataView(padded.buffer);
  const bitLenHi = Math.floor(len / 0x20000000);
  const bitLenLo = (len << 3) >>> 0;
  view.setUint32(totalLen - 8, bitLenHi, false);
  view.setUint32(totalLen - 4, bitLenLo, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  for (let offset = 0; offset < totalLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      SHA256_W[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const w15 = SHA256_W[i - 15]!;
      const w2 = SHA256_W[i - 2]!;
      const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
      const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
      SHA256_W[i] = (SHA256_W[i - 16]! + s0 + SHA256_W[i - 7]! + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const s1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + SHA256_K[i]! + SHA256_W[i]!) >>> 0;
      const s0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, "0"))
    .join("");
}

/**
 * 计算自定义 JS 插件集合的确定性 SHA-256 哈希（顺序无关，任意 1 字符 kind/id/code 变动必改哈希）。
 * 用于严格界定沙箱预热 bake Worker 的安全隔离作用域。
 */
export function computePluginSetHash(
  customJsAssets?: ReadonlyArray<{ kind?: string; id?: string; code?: string }> | null,
): string {
  if (!Array.isArray(customJsAssets) || customJsAssets.length === 0) {
    return sha256HexSync("[]");
  }
  const tuples: Array<[string, string, string]> = [];
  for (const item of customJsAssets) {
    if (!item || typeof item !== "object") continue;
    tuples.push([
      typeof item.kind === "string" ? item.kind : String(item.kind ?? ""),
      typeof item.id === "string" ? item.id : String(item.id ?? ""),
      typeof item.code === "string" ? item.code : String(item.code ?? ""),
    ]);
  }
  tuples.sort((a, b) => {
    if (a[0] !== b[0]) return a[0] < b[0] ? -1 : 1;
    if (a[1] !== b[1]) return a[1] < b[1] ? -1 : 1;
    if (a[2] !== b[2]) return a[2] < b[2] ? -1 : 1;
    return 0;
  });
  return sha256HexSync(JSON.stringify(tuples));
}

type PendingExec = {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timer: number;
};

class OpaqueVfxSandboxBridge {
  private iframe: HTMLIFrameElement | null = null;
  private readyPromise: Promise<void> | null = null;
  private pending = new Map<string, PendingExec>();
  private reqSeq = 1;
  private listenerAttached = false;

  private onMessage = (event: MessageEvent) => {
    if (!this.iframe || event.source !== this.iframe.contentWindow) return;
    const msg = event.data as Record<string, unknown> | null;
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "exec-result" && typeof msg.requestId === "string") {
      const entry = this.pending.get(msg.requestId);
      if (!entry) return;
      this.pending.delete(msg.requestId);
      window.clearTimeout(entry.timer);
      if (msg.ok) entry.resolve(msg.result);
      else entry.reject(new Error(typeof msg.error === "string" ? msg.error : "沙箱执行失败"));
    }
  };

  private ensureBridge(): Promise<void> {
    if (this.readyPromise) return this.readyPromise;
    if (typeof document === "undefined") {
      return Promise.reject(new Error("当前环境不支持浏览器沙箱 iframe"));
    }

    if (!this.listenerAttached) {
      window.addEventListener("message", this.onMessage);
      this.listenerAttached = true;
    }

    this.readyPromise = new Promise<void>((resolve, reject) => {
      const iframe = document.createElement("iframe");
      // 严禁添加 allow-same-origin，确保隔离在 opaque null origin 中
      iframe.setAttribute("sandbox", "allow-scripts");
      iframe.src = "/vfx-sandbox.html";
      iframe.style.display = "none";
      iframe.style.width = "0";
      iframe.style.height = "0";
      iframe.style.border = "0";
      iframe.setAttribute("aria-hidden", "true");
      this.iframe = iframe;

      let settled = false;
      const bootTimer = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        this.destroy();
        reject(new Error("VFX 安全沙箱启动超时"));
      }, 10000);

      const onBootMsg = (event: MessageEvent) => {
        if (event.source !== iframe.contentWindow) return;
        const msg = event.data as Record<string, unknown> | null;
        if (!msg || typeof msg !== "object") return;
        if (msg.type === "sandbox-ready") {
          void loadSdkWorkerBundle().then(
            ({ SDK_CORE_ESM_SOURCES, SDK_SANDBOX_RUNNER_JS }) => {
              if (settled || this.iframe !== iframe) return;
              iframe.contentWindow?.postMessage(
                {
                  type: "init",
                  sdkCoreSources: SDK_CORE_ESM_SOURCES,
                  runnerSource: SDK_SANDBOX_RUNNER_JS,
                },
                "*",
              );
            },
            (err) => {
              if (settled) return;
              settled = true;
              cleanup();
              this.destroy();
              reject(err instanceof Error ? err : new Error("加载沙箱 SDK 失败"));
            },
          );
        } else if (msg.type === "init-ack") {
          if (settled) return;
          settled = true;
          cleanup();
          if (msg.ok) resolve();
          else {
            this.destroy();
            reject(new Error(typeof msg.error === "string" ? msg.error : "沙箱初始化失败"));
          }
        }
      };

      const onIframeError = () => {
        if (settled) return;
        settled = true;
        cleanup();
        this.destroy();
        reject(new Error("无法加载 /vfx-sandbox.html"));
      };

      const cleanup = () => {
        window.clearTimeout(bootTimer);
        window.removeEventListener("message", onBootMsg);
        iframe.removeEventListener("error", onIframeError);
      };

      window.addEventListener("message", onBootMsg);
      iframe.addEventListener("error", onIframeError);
      document.body.appendChild(iframe);
    });

    return this.readyPromise;
  }

  async exec<T>(action: "verify" | "bake", payload: unknown, timeoutMs: number): Promise<T> {
    await this.ensureBridge();
    const win = this.iframe?.contentWindow;
    if (!win) throw new Error("沙箱窗口未就绪");
    const requestId = `vfx_sb_${this.reqSeq++}_${Date.now().toString(36)}`;

    return new Promise<T>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.pending.delete(requestId);
        // 超时即销毁宿主 iframe，彻底终止可能死循环的回退模块
        this.destroy();
        reject(new Error(`沙箱执行超时 (${timeoutMs}ms)`));
      }, timeoutMs + 400);

      this.pending.set(requestId, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
      });

      win.postMessage({ type: "exec", requestId, execAction: action, payload, timeoutMs }, "*");
    });
  }

  destroy(): void {
    for (const [, entry] of this.pending) {
      window.clearTimeout(entry.timer);
      entry.reject(new Error("沙箱已重置"));
    }
    this.pending.clear();
    if (this.iframe) {
      try {
        this.iframe.contentWindow?.postMessage({ type: "dispose" }, "*");
      } catch {}
      this.iframe.remove();
      this.iframe = null;
    }
    this.readyPromise = null;
    if (this.listenerAttached) {
      window.removeEventListener("message", this.onMessage);
      this.listenerAttached = false;
    }
  }
}

const sharedBridge = new OpaqueVfxSandboxBridge();

/** 在隔离的 opaque sandbox iframe (+ Blob Module Worker) 中执行 AI 插件 3 帧渲染与音频验收。 */
export async function verifyVfxPluginInSandbox(input: SandboxVerifyInput): Promise<SandboxVerifyResult> {
  try {
    const res = await sharedBridge.exec<SandboxVerifyResult>(
      "verify",
      {
        code: input.code,
        kind: input.kind,
        customAudio: Boolean(input.customAudio),
      },
      input.timeoutMs ?? 4500,
    );
    if (!res || typeof res !== "object") {
      return { ok: false, error: "沙箱未返回有效结果" };
    }
    return res;
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/** 在隔离沙箱中烘焙包含自定义 AI JS 插件的工程帧与立体声 DSP 音频（按 pluginSetHash 复用预热 Worker）。 */
export async function bakeVfxClipInSandbox(input: SandboxBakeInput): Promise<SandboxBakeResult> {
  const customJsAssets = input.customJsAssets ?? [];
  const pluginSetHash = computePluginSetHash(customJsAssets);
  const res = await sharedBridge.exec<SandboxBakeResult & { ok?: boolean; error?: string }>(
    "bake",
    {
      project: input.project,
      customPalettes: input.customPalettes ?? [],
      customShapes: input.customShapes ?? [],
      customJsAssets,
      pluginSetHash,
      includeAudio: Boolean(input.includeAudio),
    },
    input.timeoutMs ?? 8000,
  );
  if (!res || typeof res !== "object") {
    throw new Error("沙箱烘焙未返回有效结果");
  }
  if (res.ok === false) {
    throw new Error(typeof res.error === "string" && res.error ? res.error : "沙箱烘焙失败");
  }
  return {
    ...res,
    pluginSetHash: res.pluginSetHash ?? pluginSetHash,
  };
}

/** 销毁沙箱宿主 iframe。 */
export function destroyVfxSandbox(): void {
  sharedBridge.destroy();
}
