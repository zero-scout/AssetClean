import { hudMarkup, style } from "./game-hud";
import { validate, type SceneDoc } from "./model";
import { modelCredit } from "../../../../packages/game-kit";

function encodeModel(bytes: ArrayBuffer): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(new Error("无法读取场景模型"));
    reader.readAsDataURL(new Blob([bytes]));
  });
}

const escapeText = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export async function exportGame(doc: SceneDoc, getData: (id: string) => Promise<ArrayBuffer>, signal: AbortSignal): Promise<void> {
  // Omit every hidden object and unused project asset from a shared copy.
  const scene = validate({
    title: doc.title,
    objective: doc.objective,
    victory: doc.victory,
    camera: doc.camera,
    theme: doc.theme,
    rules: doc.rules,
    objects: doc.objects.filter((o) => !o.hidden),
  });
  if (scene.objects.filter((o) => o.role === "player").length !== 1 || !scene.objects.some((o) => o.role === "solid"))
    throw new Error("离线游戏需要一名可见玩家和至少一个固定碰撞体");
  const { default: runtime } = await import("virtual:scene3d-standalone");
  const models = new Map<string, string>();
  for (const item of scene.objects) {
    if (item.asset && !models.has(item.asset)) models.set(item.asset, await encodeModel(await getData(item.asset)));
  }
  const title = escapeText(scene.title);
  const notices = [runtime.licenses, modelCredit(models.keys())].filter(Boolean).join("\n\n");
  const manifest = JSON.stringify({ scene, models: [...models] }).replaceAll("<", "\\u003c");
  const script = runtime.script.replace(/<\/script/gi, (match) => "<\\/" + match.slice(2));
  const result = new Blob(
    [
      `<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; img-src blob: data:; connect-src blob: data:; worker-src blob:; base-uri 'none'; form-action 'none'">
<title>${title}</title>
<style>${style}</style>
<body>
${hudMarkup(title)}
<dialog id="complete" aria-labelledby="end-title">
  <small>${title}</small><h2 id="end-title">挑战完成</h2><p id="record"></p><p id="best"></p><button id="again">再玩一次</button>
</dialog>
<dialog id="notices" aria-labelledby="license-title">
  <h2 id="license-title">第三方开源许可</h2>
  <pre>${escapeText(notices)}</pre><form method="dialog"><button>关闭</button></form>
</dialog>
<script id="manifest" type="application/json">`,
      manifest,
      `</script>
<script>`,
      script,
      `</script></body></html>`,
    ],
    { type: "text/html;charset=utf-8" },
  );
  signal.throwIfAborted();
  const link = document.createElement("a");
  link.download =
    (scene.title
      .replace(/[<>:"/\\|?*]/g, "-")
      .replace(/[. ]+$/, "")
      .slice(0, 60) || "game") + ".html";
  link.href = URL.createObjectURL(result);
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}
