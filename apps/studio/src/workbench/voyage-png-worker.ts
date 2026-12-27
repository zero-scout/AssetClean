// 在 Worker 内编码，避免浏览器将整批 PNG 排到主线程空闲时才处理。
self.onmessage = async ({ data }: MessageEvent<ImageBitmap[]>) => {
  try {
    const images = await Promise.all(data.map(async bitmap => {
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      canvas.getContext("bitmaprenderer")!.transferFromImageBitmap(bitmap);
      return canvas.convertToBlob({ type: "image/png" });
    }));
    self.postMessage(images);
  } catch {
    self.postMessage(null);
  }
};

export {};
