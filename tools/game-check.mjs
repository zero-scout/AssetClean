// Local one-file diagnostics. The path comes exclusively from the user at launch.
// Never accept a URL, a script, an input sequence or another path from the model.
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { bindGameSource, PackError } from "./web-game-pack.mjs";
import { createPlaySession, playTool } from "./web-game-play.mjs";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { auditHtml, bindHtmlFile, screens } from "./web-game-audit.mjs";

export const checkTool = {
  name: "check_web_game",
  title: "检查当前 HTML 游戏的启动画面",
  description:
    "Read-only cold start of the user-selected standalone HTML game in offline Edge. One call checks desktop (1280×800), phone landscape (844×390) and portrait (390×844) unless narrowed. Reports file hash, blank or changing frames, first runtime error locations, blocked resources and possible layout/control issues. Cannot verify playability or modify the file. No URL or path input.",
  inputSchema: {
    type: "object",
    properties: {
      devices: {
        type: "array",
        minItems: 1,
        maxItems: 3,
        uniqueItems: true,
        items: { type: "string", enum: Object.keys(screens) },
        description: "Omit to check all three sizes.",
      },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
};

export const packTool = {
  ...checkTool,
  name: "pack_web_game",
  title: "导出当前 HTML 游戏并检查离线启动",
  description:
    "Bundle the user's selected HTML entry and relative JS/TS/CSS sources with esbuild, including installed Three.js and Rapier 3D compat when used. Write a new, hash-named standalone HTML to game-exports/ beside the entry. No source changes, no overwrite, no external fetch or project commands. Verify the bytes and inspect offline startup in desktop, landscape and portrait, or a subset. Returns a relative file name, digest, size, and review flags. No paths accepted. This does not prove gameplay or file:// compatibility.",
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
};
export function checkServerOptions(file, images = false, play = false, pack = false) {
  return {
    command: process.execPath,
    args: [
      fileURLToPath(import.meta.url),
      "--mcp",
      ...(images ? ["--images"] : []),
      ...(play ? ["--play"] : []),
      ...(pack ? ["--pack"] : []),
      resolve(file),
    ],
    enabled: true,
    enabled_tools: [pack ? packTool.name : checkTool.name, ...(play ? [playTool.name] : [])],
    ...(play || pack
      ? {
          tools: {
            ...(play ? { play_web_game: { approval_mode: "approve" } } : {}),
            ...(pack ? { pack_web_game: { approval_mode: "approve" } } : {}),
          },
        }
      : {}),
    startup_timeout_sec: 15,
    tool_timeout_sec: 95,
  };
}

function textContent(value) {
  return { type: "text", text: JSON.stringify(value) };
}

export function gameCheckInstructions({ images = false, play = false, pack = false } = {}) {
  const primary = pack
    ? "For a single HTML delivery, pack_web_game bundles the selected JS/TS and CSS, retains originals and checks offline startup in all 3 sizes. Use the built artifact for tests."
    : "For a cold-start check of the selected HTML game, check_web_game covers desktop and both mobile orientations in ONE call. Omit devices for all three.";
  const visual = images
    ? "JPEGs follow the metrics. Check the images for framing and HUD overlap."
    : "Metrics only. Inspect screenshots separately when judging visual overlap.";
  const playing = play
    ? "For gameplay, play_web_game opens the same game with a paused JS clock. One key/touch per receipt. Reasoning time does not consume the timer."
    : "Startup is not a playtest.";
  return [primary, visual, playing, "No file paths or scripts."].join(" ");
}

export function createCheckServer(read, { images = false, play = false, channel, pack } = {}) {
  const primary = pack ? packTool : checkTool;
  const server = new Server(
    { name: "assetclean-game-check", version: "1.0.0" },
    {
      capabilities: { tools: {} },
      instructions: gameCheckInstructions({ images, play, pack: !!pack }),
    },
  );
  const playable = play ? createPlaySession(read, { channel }) : null;
  server.onclose = () => {
    void playable?.close();
  };
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [primary, ...(play ? [playTool] : [])] }));
  let busy = false;
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const args = params.arguments ?? {};
    const error = (code, hint) => ({ isError: true, content: [textContent({ code, hint })] });
    if (busy) return error("check_in_progress", "Wait for the preceding action. No new input was applied.");
    if (playable && params.name === playTool.name) {
      busy = true;
      try {
        return await playable.call(args);
      } finally {
        busy = false;
      }
    }
    if (
      params.name !== primary.name ||
      Object.keys(args).some((field) => field !== "devices") ||
      (args.devices !== undefined &&
        (!Array.isArray(args.devices) ||
          !args.devices.length ||
          args.devices.length > 3 ||
          new Set(args.devices).size !== args.devices.length ||
          args.devices.some((item) => typeof item !== "string" || !Object.hasOwn(screens, item))))
    )
      return error(
        "invalid_audit_request",
        "Only the optional devices array (desktop, landscape, portrait) is accepted. No paths.",
      );
    busy = true;
    try {
      let built;
      if (pack) {
        try {
          built = await pack.compile();
        } catch (e) {
          if (e instanceof PackError) return { isError: true, content: [textContent(e.details)] };
          return error(
            "pack_unavailable",
            "Check the local entry, module imports, and write access to game-exports/. No successful export was verified.",
          );
        }
      }
      const html = built?.html ?? (await read().catch(() => null));
      if (!html)
        return error(
          "file_unavailable",
          "The selected file is unavailable, empty, too large or has changed location. Ask the owner to verify it.",
        );
      const { summary, shots } = await auditHtml(html, { devices: args.devices, images, channel });
      const content = [textContent(built ? { artifact: built.artifact, ...summary } : summary)];
      for (const shot of shots) {
        content.push(
          { type: "text", text: shot.device },
          { type: "image", mimeType: "image/jpeg", data: shot.bytes.toString("base64") },
        );
      }
      return { content };
    } catch {
      return error(
        "check_unavailable",
        "Cannot launch the offline check. Verify the local browser installation. No conclusion about the game.",
      );
    } finally {
      busy = false;
    }
  });
  return server;
}

async function main(args) {
  const mcp = args.includes("--mcp");
  const images = args.includes("--images");
  const play = args.includes("--play");
  const packing = args.includes("--pack");
  const files = args.filter((x) => !["--mcp", "--images", "--play", "--pack"].includes(x));
  if (files.length !== 1 || files[0].startsWith("-") || ((images || play) && !mcp))
    throw Error(
      "请使用 npm run game:check -- ./index.html，或 node tools/game-check.mjs --mcp [--pack] [--images] [--play] ./index.html",
    );
  const pack = packing ? await bindGameSource(files[0]).catch(() => null) : undefined;
  const read = packing ? pack?.read : await bindHtmlFile(files[0]).catch(() => null);
  if (!read) throw Error("请选择本机已有的单文件 HTML 游戏。");
  if (mcp) {
    const server = createCheckServer(read, { images, play, pack });
    await server.connect(new StdioServerTransport());
  } else {
    const built = await pack?.compile();
    const { summary } = await auditHtml(built?.html ?? (await read()));
    console.log(JSON.stringify(built ? { artifact: built.artifact, ...summary } : summary, null, 2));
    if (summary.status === "review") process.exitCode = 1;
    if (summary.devices.some((row) => row.flags.includes("inspection_inconclusive"))) process.exitCode = 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(
      error instanceof PackError
        ? JSON.stringify(error.details)
        : String(error.message).startsWith("请")
          ? error.message
          : "检查未完成。请确认本机已安装 Edge，并且文件大小在 24 MiB 以内。",
    );
    process.exitCode = 2;
  });
}
