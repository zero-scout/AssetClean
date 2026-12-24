# AssetClean Community

[中文说明](README.zh-CN.md) · [Self-hosting](docs/self-host.md) · [Compute adapter](docs/compute.md) · [Asset terms](ASSETS.md)

A browser workspace for building game interfaces. Import a layered PSD or PNG, adjust the hierarchy, replace textures, and export a project for Cocos Creator 2.x or 3.x, Godot, Unity or Unreal. Local work stays in the browser until you choose a cloud action.

![The skin workshop showing the original and replacement textures](apps/studio/src/workbench/updates/skin.webp)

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
