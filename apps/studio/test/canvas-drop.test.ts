import { describe, expect, it, vi } from "vitest";
import {
  computeDropCanvasAnchor,
  computePlacedImageFrame,
  decodeDataImageUri,
  extractClipboardImageFiles,
  extractImageSrcFromHtml,
  isExternalAssetDrag,
  isLikelyImageFile,
  normalizeImageFileName,
  processCanvasDrop,
  resolveDroppedAssets,
} from "../src/editor/canvas-drop";

function makeDataTransfer(opts: {
  types?: string[];
  files?: File[];
  items?: Array<{ kind: string; type: string; file: File | null }>;
  data?: Record<string, string>;
}): DataTransfer {
  const data = opts.data ?? {};
  return {
    types: opts.types ?? [],
    files: (opts.files ?? []) as unknown as FileList,
    items: (opts.items ?? []).map((item) => ({
      kind: item.kind,
      type: item.type,
      getAsFile: () => item.file,
    })) as unknown as DataTransferItemList,
    getData: (type: string) => data[type] ?? "",
  } as unknown as DataTransfer;
}

describe("画布拖放与剪贴板图片置入工具（canvas-drop）", () => {
  it("区分外部素材拖入与内部图层 / VFX 节点拖拽", () => {
    expect(isExternalAssetDrag({ types: ["Files"] })).toBe(true);
    expect(isExternalAssetDrag({ types: ["application/x-moz-file"] })).toBe(true);
    expect(isExternalAssetDrag({ types: ["text/html", "text/uri-list"] })).toBe(true);
    expect(isExternalAssetDrag({ types: ["text/plain", "application/x-studio-layer"] })).toBe(false);
    expect(isExternalAssetDrag({ types: ["application/avfx-node", "text/plain"] })).toBe(false);
    expect(isExternalAssetDrag(null)).toBe(false);
  });

  it("识别 PNG/JPG/WebP/GIF/SVG 与无扩展名聊天缓存图，并过滤非图片资源", () => {
    expect(isLikelyImageFile({ name: "hero.jpg", type: "image/jpeg" })).toBe(true);
    expect(isLikelyImageFile({ name: "icon.webp", type: "" })).toBe(true);
    expect(isLikelyImageFile({ name: "shape.svg", type: "" })).toBe(true);
    // QQ/微信部分临时图可能没有 MIME 且无常见后缀
    expect(isLikelyImageFile({ name: "9f86d081884c7d65", type: "" })).toBe(true);
    expect(isLikelyImageFile({ name: "ui.psd", type: "" })).toBe(false);
    expect(isLikelyImageFile({ name: "bundle.zip", type: "" })).toBe(false);
    expect(isLikelyImageFile({ name: "hit.mp3", type: "audio/mpeg" })).toBe(false);
    expect(isLikelyImageFile({ name: "data.json", type: "" })).toBe(false);

    expect(normalizeImageFileName("C:\\fakepath\\shot.jpg", "image/jpeg")).toEqual({
      fileName: "shot.jpg",
      mimeType: "image/jpeg",
    });
    expect(normalizeImageFileName("9f86d081", "")).toEqual({
      fileName: "9f86d081.png",
      mimeType: "image/png",
    });
    expect(normalizeImageFileName("", "image/webp")).toEqual({
      fileName: "dropped-image.webp",
      mimeType: "image/webp",
    });
  });

  it("提取多张图片、将 .svg 保留为画布图层，而将 .psd/.zip 归类为项目导入文件", async () => {
    const f1 = new File(["a"], "card.jpg", { type: "image/jpeg" });
    const f2 = new File(["<svg/>"], "badge.svg", { type: "image/svg+xml" });
    const psd = new File(["8BPS"], "lobby.psd", { type: "" });
    const sfx = new File(["RIFF"], "click.wav", { type: "audio/wav" });

    const multiImages = await resolveDroppedAssets(makeDataTransfer({
      types: ["Files"],
      files: [f1, f2],
    }));
    expect(multiImages.projectFile).toBeUndefined();
    expect(multiImages.imageFiles.map((f) => f.name)).toEqual(["card.jpg", "badge.svg"]);

    const withPsd = await resolveDroppedAssets(makeDataTransfer({
      types: ["Files"],
      files: [psd, sfx],
    }));
    expect(withPsd.projectFile?.name).toBe("lobby.psd");
    expect(withPsd.audioFiles.map((f) => f.name)).toEqual(["click.wav"]);
  });

  it("纯本地解码 HTML 内的 data:image/...，并对 file:/// 与跨域 URL 返回可操作提示原因", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const onePixelPng = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const decoded = decodeDataImageUri(onePixelPng, "chat-pic");
    expect(decoded?.name).toBe("chat-pic.png");
    expect(decoded?.type).toBe("image/png");
    expect(decoded?.size).toBeGreaterThan(20);

    expect(extractImageSrcFromHtml('<img class="pic" src="https://example.com/a.jpg?x=1&amp;y=2">')).toBe(
      "https://example.com/a.jpg?x=1&y=2",
    );

    const htmlData = await resolveDroppedAssets(makeDataTransfer({
      types: ["text/html"],
      data: { "text/html": `<img src="${onePixelPng}">` },
    }));
    expect(htmlData.imageFiles).toHaveLength(1);
    expect(fetchSpy).not.toHaveBeenCalled();

    const localUri = await resolveDroppedAssets(makeDataTransfer({
      types: ["text/uri-list", "text/html"],
      data: {
        "text/uri-list": "# comment\r\nfile:///C:/Users/demo/Documents/Tencent%20Files/pic.jpg",
      },
    }));
    expect(localUri.imageFiles).toEqual([]);
    expect(localUri.blockedReason).toBe("local-file-uri");
    expect(fetchSpy).not.toHaveBeenCalled();

    const crossOrigin = await resolveDroppedAssets(makeDataTransfer({
      types: ["text/uri-list"],
      data: { "text/uri-list": "https://cdn.example.com/banner.webp" },
    }), "http://127.0.0.1:8787");
    expect(crossOrigin.imageFiles).toEqual([]);
    expect(crossOrigin.blockedReason).toBe("cross-origin-url");
    expect(fetchSpy).not.toHaveBeenCalled();

    fetchSpy.mockRestore();
  });

  it("正确计算画布落点坐标、边界钳制、多图错开偏移与超大图片缩放", () => {
    const anchor = computeDropCanvasAnchor(520, 310, { left: 200, top: 150, width: 640, height: 360 }, 0.5);
    expect(anchor).toEqual({ x: 640, y: 320 });

    expect(computePlacedImageFrame(200, 100, 1280, 720, { anchor, index: 0 })).toEqual({
      x: 540,
      y: 270,
      width: 200,
      height: 100,
    });
    expect(computePlacedImageFrame(200, 100, 1280, 720, { anchor, index: 1 })).toEqual({
      x: 564,
      y: 294,
      width: 200,
      height: 100,
    });
    // 贴近右下角松手时限制在画板以内
    expect(computePlacedImageFrame(200, 100, 1280, 720, { anchor: { x: 1270, y: 715 }, index: 0 })).toEqual({
      x: 1080,
      y: 620,
      width: 200,
      height: 100,
    });
    // 超大图按 0.8× 画布比例等比缩放
    expect(computePlacedImageFrame(4000, 2000, 1280, 720, { index: 0 })).toEqual({
      x: 128,
      y: 104,
      width: 1024,
      height: 512,
    });
  });

  it("对 clipboardData.items 与 files 中的同一张粘贴截图去重并规范命名", () => {
    const clipBlob = new File(["pngdata"], "", { type: "image/png" });
    const extracted = extractClipboardImageFiles(makeDataTransfer({
      files: [clipBlob],
      items: [{ kind: "file", type: "image/png", file: clipBlob }],
    }), 1700000000000);
    expect(extracted).toHaveLength(1);
    expect(extracted[0]!.name).toBe("pasted-image-1700000000000.png");
    expect(extracted[0]!.type).toBe("image/png");
  });

  it("processCanvasDrop 遇到本地 file:// 路径时发出 Ctrl+V 引导通知", async () => {
    const addImages = vi.fn();
    const addAudio = vi.fn();
    const onNotice = vi.fn();
    await processCanvasDrop({
      dataTransfer: makeDataTransfer({
        types: ["text/uri-list"],
        data: { "text/uri-list": "file:///C:/Users/test/Tencent%20Files/img.jpg" },
      }),
      origin: "http://127.0.0.1:8787",
      addImages,
      addAudio,
      onNotice,
    });
    expect(addImages).not.toHaveBeenCalled();
    expect(onNotice).toHaveBeenCalledWith(expect.objectContaining({
      tone: "info",
      message: expect.stringContaining("Ctrl+V"),
    }));
  });
});
