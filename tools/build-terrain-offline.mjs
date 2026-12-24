// Build the same local-only terrain workspace as a file:// page. No Vite server needed.
import { build } from "esbuild";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const studio = join(root, "apps", "studio");
const output = resolve(process.argv[2] ?? join(root, "dist", "terrain-studio.html"));
const { outputFiles, metafile } = await build({
  absWorkingDir: root,
  entryPoints: ["apps/studio/src/terrain/offline.tsx"],
  tsconfig: join(studio, "tsconfig.json"),
  bundle: true,
  format: "iife",
  target: "es2022",
  charset: "utf8",
  minify: true,
  write: false,
  metafile: true,
  outfile: "offline.js",
  define: { "process.env.NODE_ENV": '"production"' },
  plugins: [
    {
      name: "inline-terrain-resources",
      setup(ctx) {
        ctx.onResolve({ filter: /\?raw$/ }, ({ resolveDir, path }) => ({
          path: resolve(resolveDir, path.slice(0, -4)),
          namespace: "raw",
        }));
        ctx.onLoad({ filter: /.*/, namespace: "raw" }, async ({ path }) => ({
          contents: await readFile(path, "utf8"),
          loader: "text",
        }));
      },
    },
  ],
});

const inputs = Object.keys(metafile.inputs);
if (inputs.some((name) => /src\/(account\/|terrain\/AiTexture)/.test(name))) {
  throw new Error("The offline studio must stay independent of account and AI modules.");
}
const licenses = [];
// Linked dependencies can be on another drive and already have an absolute path.
const packages = new Set(
  inputs.flatMap((file) => file.match(/^.*node_modules\/(?:@[^/]+\/)?[^/]+/) ?? []).map((pkg) => resolve(root, pkg)),
);
// JSZip's browser entry already bundles these modules, so esbuild cannot see them individually.
if (inputs.some((file) => file.endsWith("/jszip/dist/jszip.min.js"))) {
  const fromZip = createRequire(import.meta.url).resolve("jszip/package.json");
  for (const name of ["pako", "setimmediate", "lie", "immediate"]) {
    const from = name === "immediate" ? createRequire(fromZip).resolve("lie/package.json") : fromZip;
    packages.add(dirname(createRequire(from).resolve(name + "/package.json")));
  }
}
for (const folder of [...packages].sort()) {
  const meta = JSON.parse(await readFile(join(folder, "package.json"), "utf8"));
  const license = (await readdir(folder)).find((file) => /^licen[sc]e(\.(?:txt|md|markdown))?$/i.test(file));
  if (!license) throw new Error("Missing license file for " + meta.name);
  licenses.push(meta.name + " " + meta.version + "\n" + (await readFile(join(folder, license), "utf8")));
}
const css = outputFiles.find((file) => file.path.endsWith(".css")).text;
const js = outputFiles.find((file) => file.path.endsWith(".js")).text;
const icon = (await readFile(join(studio, "public/brand-icon-192.png"))).toString("base64");
const html = [
  '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width,initial-scale=1">',
  "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; connect-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; script-src 'unsafe-inline'\">",
  "<title>像素地形工坊 · AssetClean AI 离线版</title>",
  '<link rel="icon" href="data:image/png;base64,' + icon + '">',
  "<style>" + css + "</style></head>",
  '<body><div id="root"></div><noscript>请使用支持 JavaScript 的浏览器打开此文件。</noscript>',
  '<script type="text/plain" id="licenses">' + licenses.join("\n\n").replace(/<\/script/gi, "<\\/script") + "</script>",
  "<script>" + js.replace(/<\/script/gi, "<\\/script") + "</script></body></html>",
].join("\n");
await mkdir(dirname(output), { recursive: true });
await writeFile(output, html, "utf8");
console.log("Wrote", output, Buffer.byteLength(html), "bytes", packages.size, "dependency notices");
