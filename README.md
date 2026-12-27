# AssetClean Community

[中文说明](README.zh-CN.md) · [让 AI 帮你安装](#install-with-an-ai-agent) · [Self-hosting](docs/self-host.md) · [Compute adapter](docs/compute.md) · [Asset terms](ASSETS.md)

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

## Develop

Read [the contribution guide](CONTRIBUTING.md) and [security notes](SECURITY.md). Find changes in [the changelog](CHANGELOG.md) and priorities in [the roadmap](ROADMAP.md).

First-party source is [Apache-2.0](LICENSE). See [asset and brand terms](ASSETS.md), [third-party notices](THIRD_PARTY_NOTICES.md) and the [Blender add-on license](tools/blender-link/addon/LICENSE).
