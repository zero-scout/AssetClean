# AssetClean Community

[Official site / 官网](https://aclean.cc/) · [中文说明](README.zh-CN.md) · [让 AI 帮你安装](#install-with-an-ai-agent) · [MCP](#mcp) · [Self-hosting](docs/self-host.md) · [Compute adapter](docs/compute.md) · [Asset terms](ASSETS.md)

A browser workspace for building game interfaces. Import a layered PSD or PNG, adjust the hierarchy, replace textures, and export a project for Cocos Creator 2.x or 3.x, Godot, Unity or Unreal. Local work stays in the browser until you choose a cloud action.

![The skin workshop showing the original and replacement textures](apps/studio/src/workbench/updates/skin.webp)

## Install with an AI agent

点击代码块右上角的复制按钮，把整段提示词发给能在你电脑上执行命令的 AI Agent，比如 Codex 或 Claude Code。

```text
请在这台电脑上安装并启动 AssetClean 社区版。
项目地址 https://github.com/zero-scout/AssetClean

1. 检查 Node.js 24 和 npm 11，优先用已有环境。
   用 Git 克隆到新目录，没装 Git 就下载 main 分支的 ZIP 并解压。
   保留已有项目和全局设置，无需登录或配置 API Key。
2. 在仓库根目录依次执行以下命令，遇到错误先排查。
   npm ci --ignore-scripts
   npm run build
3. 启动前设置 HOST=127.0.0.1。如果 8787 已占用，用 PORT
   指定空闲端口，别停掉已有服务。然后运行 npm start。
4. 打开 http://127.0.0.1:8787/workbench（按实际端口调整），
   验证工作台能加载。保持服务运行，告诉我访问地址、安装目录、
   如何停止和下次启动。如果没装好，请说明卡在哪一步。
```

<details>
<summary>English prompt for your local AI agent</summary>

```text
Install and start AssetClean Community on this computer.
Repository https://github.com/zero-scout/AssetClean

1. Check for Node.js 24 and npm 11. Clone into a new directory or download
   and extract the main branch ZIP if Git is unavailable. Keep existing
   projects and global settings intact. No login or API key is needed.
2. Run these commands from the repository root. Resolve errors as you go.
   npm ci --ignore-scripts
   npm run build
3. Set HOST=127.0.0.1. If 8787 is busy, set PORT to a free port without
   stopping the existing service. Then run npm start.
4. Open http://127.0.0.1:8787/workbench using the actual port and verify
   that the workbench loads. Leave it running and tell me the URL, install
   path and how to stop and restart it. Report any step you could not finish.
```

</details>

## Run locally

Use Node.js 24 and npm 11. In the repository root run

```sh
npm ci --ignore-scripts
npm run build
npm start
```

Open [the workbench](http://127.0.0.1:8787/workbench). Choose **打开内置示例**, duplicate a layer, save, reload and export. The current interface is in Simplified Chinese. No service key or login is needed for local files.

For Docker, run `docker compose up --build`. The default port is bound to loopback. See the [guide](docs/self-host.md) before sharing the site or migrating data.

## What you get

- A layered canvas, local projects, PSD import/export, texture replacement, atlas and sprite tools, effects and terrain editors.
- A 3D editor with local playtesting, edit history and optional pairing with your own agent. See [the game guide](apps/studio/public/game-lab/quickstart.md).
- Accounts, versioned project storage, sharing and project permissions on your own server. The community database is independent.
- Client-side model connections and a [server-side adapter interface](apps/server/src/compute.ts). Hosted inference, provider keys, queues, payment services and hosted allowances are not included. A [local echo example](examples/compute/echo.mjs) shows the chat protocol without contacting a provider.

## MCP

Connect your own AI agent to the canvas, a game or an engine project. The [hosted workbench](https://aclean.cc/workbench) requires sign-in for agent pairing. Keep the paired tab open. Treat the pairing link like a password and disconnect when done. Your agent's model fees still apply.

| Where to start | What the agent can do |
| --- | --- |
| **2D editor** → AI 对话 → 连接我的 Agent | Copy the HTTP MCP configuration. Read frames, layers and selection, choose a preset, create or align elements, rename layers and reply in the chat panel. Undo a batch with Ctrl+Z. |
| **[3D game studio](apps/studio/public/game-lab/quickstart.md)** → 连接 Agent | Copy the JSON or Codex TOML configuration. Inspect the scene, find models, build a level, edit rules and run a playtest. Replay the same inputs after a change. Sharing the camera view requires permission. |
| **Engine plug-in** → MCP | Enable the local service in the editor and use the address in its panel. Inspect the project, preview a PSD, import a UI and check texture changes before writing them back. |
| **[Standalone HTML game](tools/game-check.mjs)** | Start the local stdio server with `node tools/game-check.mjs --mcp ./index.html`. Check startup in offline Edge at desktop and two phone sizes. Opt in to interactive input with `--play`, screenshots with `--images` or bundling with `--pack`. |

<details>
<summary>Tool names and plug-in guides</summary>

- **Canvas** — `get_canvas_state`, `list_ui_presets`, `apply_canvas_actions`. Both the canvas and the 3D studio support `wait_user_message` and `send_chat_message`.
- **3D** — `get_scene_state`, `get_game_guidance`, `apply_scene_actions`, `get_game_view`, `test_gameplay`. Read the current revision before editing. A failed route does not prove the level is impossible.
- **Local HTML** — `check_web_game`, `play_web_game`, `pack_web_game`. A successful startup check only verifies loading.
- **[Cocos Creator 2.x](extensions/cocos2x-ui-importer/README.md) · [3.x](extensions/cocos-ui-importer/README.md) · [Unity](extensions/unity-ui-importer/README.md) · [Godot](extensions/godot-ui-importer/addons/assetclean_ui/README.md) · [Unreal](extensions/unreal-ui-importer/README.md)** — all five plug-ins expose the following eight tools on `127.0.0.1`.

| Step | Tools |
| --- | --- |
| Read project details and list existing UI assets | `get_studio_info`, `list_prefabs` |
| Inspect a PSD, then import it or an exported package | `preview_psd`, `import_psd`, `import_package` |
| Export a layered PSD, preview the texture changes, then apply them | `export_skin_psd`, `check_skin_psd`, `apply_skin_psd` |

Back up your project before writing. [Blender sync](tools/blender-link/addon/README.md) can work with a separately installed DCC MCP Blender service.

</details>

## Develop

Read [the contribution guide](CONTRIBUTING.md) and [security notes](SECURITY.md). Find changes in [the changelog](CHANGELOG.md) and priorities in [the roadmap](ROADMAP.md).

First-party source is [Apache-2.0](LICENSE). See [asset and brand terms](ASSETS.md), [third-party notices](THIRD_PARTY_NOTICES.md) and the [Blender add-on license](tools/blender-link/addon/LICENSE).
