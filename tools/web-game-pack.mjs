// Build only the local project explicitly selected at launch, never project-supplied
// build scripts. Use parse5's source offsets to leave unrelated markup unchanged.
import { build, transform } from "esbuild";
import { parse } from "parse5";
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { bindHtmlFile } from "./web-game-audit.mjs";

const studio = fileURLToPath(new URL("../", import.meta.url));
const MAX = 24 * 1024 * 1024;
const digest = (b) => createHash("sha256").update(b).digest("hex");
const inside = (root, p) => {
  const sub = relative(root, p);
  return sub && !isAbsolute(sub) && sub !== ".." && !sub.startsWith(".." + sep);
};
export class PackError extends Error {
  constructor(code, hint, location) {
    super(hint);
    this.details = { code, hint, ...(location ? { location } : {}) };
  }
}
function fail(code, hint, location) {
  throw new PackError(code, hint, location);
}
function localReference(spec) {
  if (typeof spec !== "string" || !spec || /^[.]{0,2}$/.test(spec) || /^[\\/]|[:%?#\\\x00-\x1f]/.test(spec))
    fail("non_local_reference", "用相对路径引用本地源码。请先移除远程地址、绝对路径和查询参数。");
}
function nodes(tree) {
  const parts = [];
  function visit(node) {
    if (node.tagName) parts.push(node);
    for (const child of node.childNodes ?? []) visit(child);
  }
  visit(tree);
  return parts;
}
function attr(node, key) {
  return node.attrs.find((x) => x.name === key)?.value;
}
const supported = [".js", ".mjs", ".ts", ".css"];
const readText = async (file) => new TextDecoder("utf-8", { fatal: true }).decode(await readFile(file));

export async function bindGameSource(file) {
  const readEntry = await bindHtmlFile(file);
  const input = await realpath(resolve(file));
  const dir = dirname(input);
  const output = join(dir, "game-exports");
  let previous;

  async function compile() {
    const source = await readEntry();
    const html = new TextDecoder("utf-8", { fatal: true }).decode(source);
    let total = source.length;
    const used = new Map([[input, digest(source)]]);
    const libraries = new Set();
    async function local(spec, importer = input) {
      localReference(spec);
      const target = resolve(dirname(importer), spec);
      if (
        !inside(dir, target) ||
        !supported.includes(extname(target).toLowerCase()) ||
        relative(dir, target)
          .split(sep)
          .some((s) => s === "node_modules" || s === "game-exports" || s.startsWith("."))
      )
        fail("source_scope", "只支持入口目录内的 JS、MJS、TS 和 CSS 文件。");
      const canonical = await realpath(target).catch(() => null);
      if (!canonical || canonical !== target || !inside(dir, canonical))
        fail("missing_local_file", "引用的源码不存在或指向了其他位置。");
      const info = await lstat(canonical);
      if (!info.isFile() || info.isSymbolicLink() || info.size > MAX) fail("invalid_source", "请检查源码类型和大小。");
      return canonical;
    }
    async function load(target) {
      const bytes = await readFile(target);
      total += bytes.length;
      if (total > MAX || used.size > 128) fail("source_limit", "入口和源码总计不超过 24 MiB 和 128 个文件。");
      used.set(target, digest(bytes));
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    }
    const spans = [];
    let scripts = 0;
    const markup = nodes(parse(html, { sourceCodeLocationInfo: true }));
    for (const node of markup) {
      const { tagName, sourceCodeLocation: pos } = node;
      if (!pos) continue;
      if (tagName === "base") fail("base_url", "离线导出不支持 base 地址。");
      const isCss = tagName === "link" && attr(node, "rel")?.toLowerCase() === "stylesheet";
      if (!isCss && tagName !== "script") continue;
      const src = attr(node, isCss ? "href" : "src");
      const module = attr(node, "type") === "module";
      if (src === undefined && !module) continue;
      if (
        attr(node, "async") !== undefined ||
        attr(node, "integrity") !== undefined ||
        attr(node, "nomodule") !== undefined
      )
        fail("entry_semantics", "请使用普通脚本或一个模块入口，不支持 async、integrity 或 nomodule。");
      const target = src !== undefined ? await local(src) : input;
      const body = src === undefined ? node.childNodes.map((x) => x.value ?? "").join("") : await load(target);
      let replacement;
      if (isCss) {
        if (extname(target) !== ".css" || /@import\b/i.test(body))
          fail("css_files", "请使用本地 CSS 文件，先展开 @import。");
        const css = /<\/style\b/i.test(body)
          ? (await transform(body, { loader: "css", minify: true, legalComments: "inline", target: "es2022" })).code
          : body;
        const media = attr(node, "media");
        if (media !== undefined) fail("css_media", "请将 media 条件移入 CSS 文件。");
        replacement = "<style>" + css + "</style>";
      } else {
        if (++scripts > 1 || extname(target) === ".css")
          fail("multiple_entries", "请使用一个 JS 或 TS 入口，再用相对路径导入其他模块。");
        // esbuild returns physical importer paths even when the studio's
        // dependencies are reached through workspace links or NTFS junctions.
        // Only resolve the two libraries from this installation, never from
        // the selected project or its own node_modules.
        const libraryRoot = (name) => realpath(join(studio, "node_modules", name)).catch(() => null);
        const [threeRoot, rapierRoot] = await Promise.all([libraryRoot("three"), libraryRoot("@dimforge/rapier3d-compat")]);
        let scopeError;
        const plugin = {
          name: "selected-game",
          setup(api) {
            api.onResolve({ filter: /.*/ }, async (args) => {
              if (
                args.namespace === "file" &&
                isAbsolute(args.importer) &&
                ((threeRoot && inside(threeRoot, args.importer)) || (rapierRoot && inside(rapierRoot, args.importer)))
              )
                return;
              // This hook handles only the virtual project. Dependencies resolve from
              // the studio installation; project node_modules and configs are unused.
              const id = args.path;
              if (
                id === "three" ||
                id === "@dimforge/rapier3d-compat" ||
                /^three\/addons\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+\.js$/.test(id)
              ) {
                try {
                  const rapier = id === "@dimforge/rapier3d-compat";
                  const root = rapier ? rapierRoot : threeRoot;
                  if (!root) throw new Error();
                  const entry = await realpath(rapier ? join(root, "rapier.es.js") : fileURLToPath(import.meta.resolve(id)));
                  if (!inside(root, entry)) throw new Error();
                  libraries.add(rapier ? id : "three");
                  return { path: entry };
                } catch {
                  scopeError = new PackError("missing_library", "工作台依赖不可用，请检查安装或所选 Three.js 扩展。");
                  return { errors: [{ text: "unavailable library" }] };
                }
              }
              try {
                if (!/^\.{1,2}\//.test(id))
                  fail("unsupported_library", "当前支持 Three.js、Three.js addons、Rapier 3D compat 和本地相对导入。");
                const ref = await local(id, args.namespace === "selected" ? args.importer : target);
                if (extname(ref) === ".css") fail("css_entry", "请从 HTML 的 link 引用样式表。");
                return { path: ref, namespace: "selected" };
              } catch (e) {
                scopeError = e;
                return { errors: [{ text: "unsupported dependency" }] };
              }
            });
            api.onLoad({ filter: /.*/, namespace: "selected" }, async (args) => {
              try {
                return { contents: await load(args.path), loader: extname(args.path) === ".ts" ? "ts" : "js" };
              } catch (e) {
                scopeError = e;
                return { errors: [{ text: "invalid input" }] };
              }
            });
          },
        };
        let result;
        try {
          result = await build({
            stdin: {
              contents: body,
              sourcefile: "entry",
              loader: extname(target) === ".ts" ? "ts" : "js",
              resolveDir: studio,
            },
            write: false,
            bundle: true,
            minify: true,
            logLevel: "silent",
            target: "es2022",
            format: "iife",
            platform: "browser",
            legalComments: "inline",
            plugins: [plugin],
            tsconfigRaw: { compilerOptions: {} },
            sourcemap: false,
          });
        } catch (e) {
          if (scopeError) throw scopeError;
          const where = e.errors?.[0]?.location;
          fail(
            "source_build_error",
            "打包器未能编译源码。请核对语法及导入。",
            where ? { line: where.line, column: where.column + 1 } : undefined,
          );
        }
        if (result.outputFiles.length !== 1) fail("extra_outputs", "本次构建需要额外资源，无法单文件交付。");
        const defer = module || attr(node, "defer") !== undefined;
        replacement = (defer ? '<script type="module">' : "<script>") + result.outputFiles[0].text + "</script>";
      }
      spans.push({ start: pos.startOffset, end: pos.endOffset, replacement });
    }
    if (!scripts) fail("no_entry", "入口未引用主脚本。已有独立单文件请直接使用 check_web_game。");
    let bundled = html;
    for (const { start, end, replacement } of spans.sort((a, b) => b.start - a.start))
      bundled = bundled.slice(0, start) + replacement + bundled.slice(end);
    for (const name of [...libraries].sort()) {
      const license = await readText(join(studio, "node_modules", name, "LICENSE"));
      bundled += "<!--\n" + license.replaceAll("-->", "-- >") + "\n-->";
    }
    const bytes = Buffer.from(bundled);
    if (bytes.length > MAX) fail("output_limit", "离线版超过 24 MiB。");
    for (const [path, hash] of used) {
      if ((await realpath(path)) !== path || digest(await readFile(path)) !== hash)
        fail("changed_during_build", "打包时源码发生变化。请等写入完成后重试。");
    }
    if ((await realpath(dir)) !== dir) fail("changed_location", "源目录已改变，请重新连接。");
    await mkdir(output).catch((e) => {
      if (e.code !== "EEXIST") throw e;
    });
    if ((await lstat(output)).isSymbolicLink() || (await realpath(output)) !== output)
      fail("output_scope", "请检查入口旁的 game-exports 目录。");
    const hash = digest(bytes);
    const filename = "game-" + hash.slice(0, 16) + ".html";
    const save = join(output, filename);
    let created = true;
    try {
      await writeFile(save, bytes, { flag: "wx" });
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      created = false;
    }
    const verify = await bindHtmlFile(save);
    const readBack = await verify();
    if (digest(readBack) !== hash) fail("output_mismatch", "输出位置已有不同文件，未覆盖。");
    previous = { verify, hash };
    return {
      html: readBack,
      artifact: {
        relativeFile: "game-exports/" + filename,
        created,
        sourceFiles: used.size,
        libraries: [...libraries].sort(),
        readBack: true,
      },
    };
  }
  async function read() {
    if (!previous) throw Error("Call pack_web_game before starting a playtest.");
    const html = await previous.verify();
    if (digest(html) !== previous.hash) throw Error("Export changed");
    return html;
  }
  return { compile, read };
}
