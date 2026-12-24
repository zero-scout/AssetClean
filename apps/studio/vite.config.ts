import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { promisify } from "node:util";
import { brotliCompress, constants as zlibConstants, gzip } from "node:zlib";
import { APP_PREFIXES, DEFAULT_DESCRIPTION, OG_IMAGE, ROUTE_META, SITE_NAME } from "./src/seo/routes";

const brotliAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);
const PRECOMPRESS_EXTS = new Set([".js", ".mjs", ".css", ".svg", ".json"]);
const PRECOMPRESS_MIN_BYTES = 1024;
const PRECOMPRESS_CONCURRENCY = 4;

/** 构建时输出 dist/route-meta.json：后端据此给官网页面注入标题和描述、生成站点地图，对应用路径加 noindex，其余无扩展名路径返回 404 状态。 */
function routeMeta(): Plugin {
  return {
    name: "route-meta",
    apply: "build",
    generateBundle() {
      const meta = { siteName: SITE_NAME, defaultDescription: DEFAULT_DESCRIPTION, image: OG_IMAGE, routes: ROUTE_META, appPrefixes: APP_PREFIXES };
      this.emitFile({ type: "asset", fileName: "route-meta.json", source: `${JSON.stringify(meta, null, 2)}
` });
    },
  };
}

/** 构建完成后把不可变 dist/assets 下的文本产物预压成 .br（11 档）和 .gz（9 档），彻底消除服务重启后的冷启动压缩耗时。 */
export function precompressAssets(): Plugin {
  let assetsRoot = "";
  return {
    name: "precompress-assets",
    apply: "build",
    configResolved(config) {
      assetsRoot = resolve(config.root, config.build.outDir, config.build.assetsDir);
    },
    async closeBundle() {
      if (!assetsRoot) return;
      const files: string[] = [];
      const walk = async (dir: string): Promise<void> => {
        let entries;
        try {
          entries = await readdir(dir, { withFileTypes: true });
        } catch {
          return;
        }
        for (const entry of entries) {
          const full = join(dir, entry.name);
          if (entry.isDirectory()) {
            await walk(full);
          } else if (entry.isFile() && PRECOMPRESS_EXTS.has(extname(entry.name).toLowerCase())) {
            files.push(full);
          }
        }
      };
      await walk(assetsRoot);
      if (files.length === 0) return;

      let cursor = 0;
      const worker = async (): Promise<void> => {
        while (cursor < files.length) {
          const full = files[cursor++]!;
          const raw = await readFile(full);
          if (raw.length < PRECOMPRESS_MIN_BYTES) continue;
          const [br, gz] = await Promise.all([
            brotliAsync(raw, {
              params: {
                [zlibConstants.BROTLI_PARAM_QUALITY]: 11,
                [zlibConstants.BROTLI_PARAM_LGWIN]: 22,
                [zlibConstants.BROTLI_PARAM_SIZE_HINT]: raw.length,
              },
            }),
            gzipAsync(raw, { level: 9 }),
          ]);
          const writes: Promise<void>[] = [];
          if (br.length < raw.length) writes.push(writeFile(`${full}.br`, br));
          if (gz.length < raw.length) writes.push(writeFile(`${full}.gz`, gz));
          if (writes.length > 0) await Promise.all(writes);
        }
      };
      const workerCount = Math.min(PRECOMPRESS_CONCURRENCY, files.length);
      await Promise.all(Array.from({ length: workerCount }, () => worker()));
    },
  };
}

// Bundle the runtime only when the export command is requested in development.
// The virtual module is also a lazy chunk in production. An exported game can
// open from file:// without a server, an account or the editor's module graph.
function standaloneGame(): Plugin {
  const id = "virtual:scene3d-standalone";
  const root = fileURLToPath(new URL("./", import.meta.url));
  const requireFromStudio = createRequire(import.meta.url);
  return {
    name: "scene3d-standalone",
    resolveId(name) {
      if (name === id) return "\0"+id;
    },
    async load(name) {
      if (name !== "\0"+id) return;
      const bundle = await build({
        absWorkingDir: root,
        entryPoints: ["src/scene3d/offline-game.ts"],
        bundle: true, write: false, format: "iife", platform: "browser",
        target: "es2022", minify: true, legalComments: "inline", metafile: true,
      });
      for (const file of Object.keys(bundle.metafile.inputs)) {
        if (!file.includes("node_modules/")) this.addWatchFile(resolve(root,file));
      }
      const sources = await Promise.all(["three","@dimforge/rapier3d-compat"].map(async pkg => {
        const license = resolve(dirname(requireFromStudio.resolve(pkg)),"..","LICENSE");
        this.addWatchFile(license);
        return pkg+"\n\n"+await readFile(license,"utf-8");
      }));
      const data = { script:bundle.outputFiles[0].text, licenses:sources.join("\n\n") };
      return "export default "+JSON.stringify(data)+";";
    },
  };
}

export default defineConfig({
  build: { license: { fileName: "licenses/bundled.json" } },
  optimizeDeps: { include: ["@dimforge/rapier3d-compat"] },
  plugins: [{
    name: "community-dev-boot",
    apply: "serve",
    async transformIndexHtml(html) {
      const get = async (path: string) => {
        const response = await fetch("http://127.0.0.1:8787/api/" + path, { signal: AbortSignal.timeout(3000) });
        if (!response.ok) throw new Error("Community backend unavailable");
        return response.json();
      };
      const [status, account] = await Promise.all([get("beta/status"), get("auth/me")]);
      if (status.channel !== "community" || status.closed !== false) throw new Error("Start the community backend with npm start");
      const tags = {
        "boot-version": "1", release: "beta", channel: "community",
        "mail-enabled": account.features?.mail ? "1" : "0",
        "turnstile-enabled": account.features?.turnstileSiteKey ? "1" : "0",
      };
      return {
        html: html.replace("<html ", '<html data-release="beta" '),
        tags: Object.entries(tags).map(([key, content]) => ({ tag:"meta", attrs:{ name:"ac-"+key, content } })),
      };
    },
  }, react(), routeMeta(), standaloneGame(), precompressAssets()],
  resolve: {
    // 开发阶段直接消费 workspace 源码；发布/安装后由 package exports 接管。
    alias: {
      "@ui": fileURLToPath(new URL("./src/ui/primitives/index.ts", import.meta.url)),
      "@cocos-ui-studio/uiir": fileURLToPath(new URL("../../packages/uiir/src/index.ts", import.meta.url)),
      "@cocos-ui-studio/psd-import": fileURLToPath(new URL("../../packages/psd-import/src/index.ts", import.meta.url)),
    },
  },
  server: {
    host: "127.0.0.1",
    // 开发时把 /api 转给后端（npm start，默认 8787）
    proxy: { "/api": "http://127.0.0.1:8787" },
  },
  preview: {
    proxy: { "/api": "http://127.0.0.1:8787" },
  },
});
