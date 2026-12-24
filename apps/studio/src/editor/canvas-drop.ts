const PROJECT_FILE_RE = /\.(psd|zip|prefab|tscn|t3d|xml)$/i;
const AUDIO_FILE_RE = /\.(mp3|wav|ogg|m4a|flac|aac)$/i;
const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp|svg|avif|ico)$/i;
const NON_IMAGE_EXT_RE = /\.(psd|zip|prefab|tscn|t3d|xml|json|mp3|wav|ogg|m4a|flac|aac|mp4|webm|mov|ttf|otf|woff2?|fnt|txt|md|pdf|ts|tsx|js|css|html)$/i;

const MIME_TO_EXT: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "image/bmp": ".bmp",
  "image/svg+xml": ".svg",
  "image/avif": ".avif",
  "image/x-icon": ".ico",
  "image/vnd.microsoft.icon": ".ico",
};

const EXT_TO_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".bmp": "image/bmp",
  ".svg": "image/svg+xml",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
};

export type BlockedDropReason = "local-file-uri" | "cross-origin-url";

export type ResolvedDropAssets = {
  imageFiles: File[];
  audioFiles: File[];
  projectFile?: File;
  blockedReason?: BlockedDropReason;
};

export function isProjectImportFile(file: Pick<File, "name">): boolean {
  return PROJECT_FILE_RE.test(file.name);
}

export function isAudioAssetFile(file: Pick<File, "name" | "type">): boolean {
  return file.type.startsWith("audio/") || AUDIO_FILE_RE.test(file.name);
}

export function isLikelyImageFile(file: Pick<File, "name" | "type">): boolean {
  if (file.type.startsWith("image/")) return true;
  if (IMAGE_EXT_RE.test(file.name)) return true;
  // Windows QQ/微信拖出的部分临时图可能没有 MIME 且无常见后缀，交由浏览器解码验证。
  return !file.type && !NON_IMAGE_EXT_RE.test(file.name);
}

export function normalizeImageFileName(name: string, mimeType: string): { fileName: string; mimeType: string } {
  const rawBase = (name.split(/[\\/]/).pop() ?? "").replace(/^\.+/, "").trim();
  const normalizedMime = mimeType.toLowerCase().split(";")[0]?.trim() ?? "";
  const extMatch = rawBase.match(IMAGE_EXT_RE);
  const extFromName = extMatch?.[0]?.toLowerCase();
  const extFromMime = MIME_TO_EXT[normalizedMime];
  const finalMime =
    (normalizedMime.startsWith("image/") ? normalizedMime : undefined) ??
    (extFromName ? EXT_TO_MIME[extFromName] : undefined) ??
    "image/png";
  const finalExt = extFromName ?? extFromMime ?? ".png";
  const stem = (extFromName ? rawBase.slice(0, -extFromName.length) : rawBase) || "dropped-image";
  const cleanStem = stem.replace(/[\\/:*?"<>|]+/g, "-") || "dropped-image";
  return {
    fileName: `${cleanStem}${finalExt}`,
    mimeType: finalMime,
  };
}

export function isExternalAssetDrag(dt: Pick<DataTransfer, "types"> | null | undefined): boolean {
  if (!dt) return false;
  const types = Array.from(dt.types ?? []);
  if (types.includes("application/avfx-node") || types.includes("application/x-studio-layer")) {
    return false;
  }
  if (types.includes("Files") || types.includes("application/x-moz-file")) {
    return true;
  }
  return types.includes("text/uri-list") || types.includes("text/html");
}

export function extractImageSrcFromHtml(html: string): string | undefined {
  if (!html) return undefined;
  const match = html.match(/<img\b[^>]*?\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
  const raw = match?.[1] ?? match?.[2] ?? match?.[3];
  if (!raw) return undefined;
  return raw
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .trim() || undefined;
}

export function decodeDataImageUri(uri: string, fallbackStem = "dropped-image"): File | undefined {
  const match = uri.trim().match(/^data:(image\/[a-z0-9.+-]+)((?:;[a-z0-9-]+(?:=[^;,]+)?)*),([\s\S]*)$/i);
  if (!match) return undefined;
  const mimeType = match[1]!.toLowerCase();
  const params = (match[2] ?? "").toLowerCase();
  const payload = match[3] ?? "";
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    if (params.includes(";base64")) {
      const binary = atob(payload.replace(/\s+/g, ""));
      bytes = new Uint8Array(new ArrayBuffer(binary.length));
      for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
      }
    } else {
      const decoded = decodeURIComponent(payload);
      const encoded = new TextEncoder().encode(decoded);
      bytes = new Uint8Array(new ArrayBuffer(encoded.byteLength));
      bytes.set(encoded);
    }
  } catch {
    return undefined;
  }
  const { fileName, mimeType: safeMime } = normalizeImageFileName(fallbackStem, mimeType);
  return new File([bytes], fileName, { type: safeMime });
}

function collectTransferFiles(dt: Pick<DataTransfer, "files" | "items">): File[] {
  const direct = dt.files ? Array.from(dt.files) : [];
  if (direct.length > 0) return direct;
  const fromItems: File[] = [];
  if (dt.items) {
    for (const item of Array.from(dt.items)) {
      if (item.kind !== "file") continue;
      const file = item.getAsFile();
      if (file) fromItems.push(file);
    }
  }
  return fromItems;
}

function parseUriListFirstEntry(raw: string): string | undefined {
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    return trimmed;
  }
  return undefined;
}

function isLocalPathUri(uri: string): boolean {
  return /^file:\/\//i.test(uri) || /^[a-zA-Z]:[\\/]/.test(uri);
}

export async function resolveDroppedAssets(
  dt: Pick<DataTransfer, "files" | "items" | "getData"> | null | undefined,
  currentOrigin?: string,
): Promise<ResolvedDropAssets> {
  if (!dt) return { imageFiles: [], audioFiles: [] };

  const rawFiles = collectTransferFiles(dt);
  const imageFiles: File[] = [];
  const audioFiles: File[] = [];
  let projectFile: File | undefined;

  for (const file of rawFiles) {
    if (isProjectImportFile(file)) {
      if (!projectFile) projectFile = file;
    } else if (isAudioAssetFile(file)) {
      audioFiles.push(file);
    } else if (isLikelyImageFile(file)) {
      imageFiles.push(file);
    }
  }

  if (projectFile || imageFiles.length > 0 || audioFiles.length > 0) {
    return { imageFiles, audioFiles, ...(projectFile ? { projectFile } : {}) };
  }

  const getData = typeof dt.getData === "function" ? (type: string) => dt.getData(type) : () => "";
  const uriCandidate = parseUriListFirstEntry(getData("text/uri-list"));
  const htmlCandidate = extractImageSrcFromHtml(getData("text/html"));
  const plainCandidate = getData("text/plain").trim();

  const candidates = [uriCandidate, htmlCandidate].filter((value): value is string => Boolean(value));
  if (candidates.length === 0 && plainCandidate && (plainCandidate.startsWith("data:image/") || isLocalPathUri(plainCandidate) || /^https?:\/\//i.test(plainCandidate))) {
    candidates.push(plainCandidate);
  }

  let blockedReason: BlockedDropReason | undefined;

  for (const candidate of candidates) {
    if (candidate.startsWith("data:image/")) {
      const decoded = decodeDataImageUri(candidate);
      if (decoded) {
        imageFiles.push(decoded);
        return { imageFiles, audioFiles };
      }
      continue;
    }

    if (isLocalPathUri(candidate)) {
      blockedReason ??= "local-file-uri";
      continue;
    }

    if (/^https?:\/\//i.test(candidate)) {
      try {
        const parsed = new URL(candidate);
        if (currentOrigin && parsed.origin === currentOrigin) {
          const response = await fetch(parsed.toString());
          if (response.ok) {
            const blob = await response.blob();
            const rawName = parsed.pathname.split("/").pop() || "dropped-image";
            if (blob.type.startsWith("image/") || IMAGE_EXT_RE.test(rawName)) {
              const { fileName, mimeType } = normalizeImageFileName(rawName, blob.type);
              imageFiles.push(new File([blob], fileName, { type: mimeType }));
              return { imageFiles, audioFiles };
            }
          }
        } else {
          // 跨域图片不发 fetch，避免触发服务端严格 CSP connect-src 告警
          blockedReason ??= "cross-origin-url";
        }
      } catch {
        blockedReason ??= "cross-origin-url";
      }
    }
  }

  return {
    imageFiles,
    audioFiles,
    ...(blockedReason ? { blockedReason } : {}),
  };
}

export function extractClipboardImageFiles(dt: Pick<DataTransfer, "files" | "items"> | null | undefined, now = Date.now()): File[] {
  if (!dt) return [];
  const raw: File[] = [];
  const seenKeys = new Map<string, number>();

  if (dt.items) {
    for (const item of Array.from(dt.items)) {
      if (item.kind !== "file") continue;
      if (item.type && !item.type.startsWith("image/")) continue;
      const file = item.getAsFile();
      if (!file || !isLikelyImageFile(file)) continue;
      raw.push(file);
      const key = `${file.name}::${file.size}::${file.type}`;
      seenKeys.set(key, (seenKeys.get(key) ?? 0) + 1);
    }
  }

  if (dt.files) {
    const fileSeenCount = new Map<string, number>();
    for (const file of Array.from(dt.files)) {
      if (!isLikelyImageFile(file)) continue;
      const key = `${file.name}::${file.size}::${file.type}`;
      const seenSoFar = (fileSeenCount.get(key) ?? 0) + 1;
      fileSeenCount.set(key, seenSoFar);
      // 同一张剪贴板图片会同时出现在 items 和 files，按多重集合计数去重
      if (seenSoFar <= (seenKeys.get(key) ?? 0)) continue;
      raw.push(file);
    }
  }

  return raw.map((file, index) => {
    const stem = file.name.trim() ? file.name : `pasted-image-${now}${raw.length > 1 ? `-${index + 1}` : ""}`;
    const { fileName, mimeType } = normalizeImageFileName(stem, file.type);
    if (file.name === fileName && file.type === mimeType) return file;
    return new File([file], fileName, { type: mimeType, lastModified: file.lastModified || now });
  });
}

export async function readNavigatorClipboardImages(): Promise<File[]> {
  if (typeof navigator === "undefined" || typeof navigator.clipboard?.read !== "function") {
    return [];
  }
  try {
    const items = await navigator.clipboard.read();
    const files: File[] = [];
    const now = Date.now();
    for (const item of items) {
      const imageType = item.types.find((type) => type.startsWith("image/"));
      if (!imageType) continue;
      const blob = await item.getType(imageType);
      const { fileName, mimeType } = normalizeImageFileName(
        `pasted-image-${now}${files.length > 0 ? `-${files.length + 1}` : ""}`,
        blob.type || imageType,
      );
      files.push(new File([blob], fileName, { type: mimeType }));
    }
    return files;
  } catch {
    return [];
  }
}

export type DropNotice = {
  tone: "info" | "success" | "error";
  message: string;
};

export type ProcessCanvasDropParams = {
  dataTransfer: Pick<DataTransfer, "files" | "items" | "getData"> | null | undefined;
  origin?: string;
  anchor?: { x: number; y: number };
  addImages: (files: File[], options?: { anchor?: { x: number; y: number }; sourceLabel?: "drop" | "paste" | "picker" }) => Promise<void> | void;
  addAudio: (file: File) => void;
  onDropProjectFile?: (file: File) => void;
  onNotice: (notice: DropNotice) => void;
};

export async function processCanvasDrop({
  dataTransfer,
  origin,
  anchor,
  addImages,
  addAudio,
  onDropProjectFile,
  onNotice,
}: ProcessCanvasDropParams): Promise<void> {
  const resolved = await resolveDroppedAssets(dataTransfer, origin);

  if (resolved.projectFile && onDropProjectFile && resolved.imageFiles.length === 0 && resolved.audioFiles.length === 0) {
    onDropProjectFile(resolved.projectFile);
    return;
  }

  let handled = false;
  if (resolved.imageFiles.length > 0) {
    handled = true;
    await addImages(resolved.imageFiles, { ...(anchor ? { anchor } : {}), sourceLabel: "drop" });
  }
  if (resolved.audioFiles.length > 0) {
    handled = true;
    for (const audio of resolved.audioFiles) addAudio(audio);
  }
  if (resolved.projectFile && onDropProjectFile) {
    handled = true;
    onDropProjectFile(resolved.projectFile);
  }
  if (handled) return;

  if (resolved.blockedReason === "local-file-uri") {
    onNotice({
      tone: "info",
      message: "聊天窗口传入的是本机临时路径，受浏览器安全限制无法直读：请在该图片上右键「复制」（Ctrl+C），回到画布按 Ctrl+V 即可直接置入；或先拖到桌面再拖入。",
    });
    return;
  }
  if (resolved.blockedReason === "cross-origin-url") {
    onNotice({
      tone: "info",
      message: "跨网页图片受安全策略限制无法直连拉取：请在该图片上右键「复制图片」，回到画布按 Ctrl+V 即可直接置入。",
    });
    return;
  }
  onNotice({
    tone: "error",
    message: "未识别到可置入的图片（支持 PNG / JPG / WebP / GIF / SVG，或拖入 .psd / .zip 项目包）。",
  });
}

export function computeDropCanvasAnchor(
  clientX: number,
  clientY: number,
  frameRect: Pick<DOMRectReadOnly, "left" | "top" | "width" | "height">,
  zoom: number,
): { x: number; y: number } {
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  return {
    x: (clientX - frameRect.left) / safeZoom,
    y: (clientY - frameRect.top) / safeZoom,
  };
}

export function computePlacedImageFrame(
  naturalWidth: number,
  naturalHeight: number,
  canvasWidth: number,
  canvasHeight: number,
  options?: { anchor?: { x: number; y: number }; index?: number; freeform?: boolean },
): { x: number; y: number; width: number; height: number } {
  const safeNaturalW = Math.max(1, naturalWidth);
  const safeNaturalH = Math.max(1, naturalHeight);
  const offset = (options?.index ?? 0) * 24;
  if (options?.freeform) {
    const scale = Math.min(1, 1600 / safeNaturalW, 1600 / safeNaturalH);
    const width = Math.max(1, Math.round(safeNaturalW * scale));
    const height = Math.max(1, Math.round(safeNaturalH * scale));
    const rawX = options.anchor
      ? Math.round(options.anchor.x - width / 2) + offset
      : Math.round((canvasWidth - width) / 2) + offset;
    const rawY = options.anchor
      ? Math.round(options.anchor.y - height / 2) + offset
      : Math.round((canvasHeight - height) / 2) + offset;
    return { x: rawX, y: rawY, width, height };
  }
  const safeCanvasW = Math.max(1, canvasWidth);
  const safeCanvasH = Math.max(1, canvasHeight);
  const scale = Math.min(1, (safeCanvasW * 0.8) / safeNaturalW, (safeCanvasH * 0.8) / safeNaturalH);
  const width = Math.max(1, Math.round(safeNaturalW * scale));
  const height = Math.max(1, Math.round(safeNaturalH * scale));
  const maxX = Math.max(0, Math.round(safeCanvasW - width));
  const maxY = Math.max(0, Math.round(safeCanvasH - height));
  const rawX = options?.anchor
    ? Math.round(options.anchor.x - width / 2) + offset
    : Math.round((safeCanvasW - width) / 2) + offset;
  const rawY = options?.anchor
    ? Math.round(options.anchor.y - height / 2) + offset
    : Math.round((safeCanvasH - height) / 2) + offset;
  return {
    x: Math.min(maxX, Math.max(0, rawX)),
    y: Math.min(maxY, Math.max(0, rawY)),
    width,
    height,
  };
}
