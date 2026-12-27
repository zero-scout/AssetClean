// Run with CHROME_PATH set to a local Chromium executable when the source artwork changes.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { parse } from "node:path";
import { chromium } from "playwright-core";

const root = new URL("../public/starport/", import.meta.url);
const previews = [
  ["chest.png", 160],
  ["lightning.png", 160],
  ["cards/frames-matting.webp", 640],
  ["voyage/lobby-sunny.webp", 576],
  ["voyage/lobby-glacier.webp", 448],
  ["voyage/market-sunny.webp", 576],
  ["voyage/market-glacier.webp", 160],
];

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
try {
  const page = await browser.newPage({ offline: true });
  await mkdir(new URL("previews/", root), { recursive: true });
  for (const [source, width] of previews) {
    const original = await readFile(new URL(source, root));
    const data = await page.evaluate(async ({ b64, width }) => {
      const image = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), c => c.charCodeAt(0))]));
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = Math.round(image.height * width / image.width);
      const ctx = canvas.getContext("2d");
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      image.close();
      return canvas.toDataURL("image/webp", 0.88);
    }, { b64: original.toString("base64"), width });
    if (!data.startsWith("data:image/webp;base64,")) throw new Error("WebP encoder unavailable");
    const thumbnail = Buffer.from(data.split(",")[1], "base64");
    if (thumbnail.length >= original.length) throw new Error(`No size reduction for ${source}`);
    await writeFile(new URL(`previews/${parse(source).name}.webp`, root), thumbnail);
    console.log(source, original.length, "->", thumbnail.length);
  }
} finally {
  await browser.close();
}
