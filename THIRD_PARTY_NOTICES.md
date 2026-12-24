# Third-Party Notices

## Browser distribution

A Studio production build includes the licenses of bundled JavaScript packages in dist/licenses/bundled.json.
The [JetBrains Mono copyright notice and SIL Open Font License](apps/studio/public/licenses/jetbrains-mono.txt) accompany the font files at /licenses/jetbrains-mono.txt.

This repository uses third-party open-source components. The terms for each component appear below or in the linked notices.

---

## 1. AlanUncommon/anormal-vfx-pix

- **Location:** `apps/studio/src/vfx/sdk/`
- **Source:** https://github.com/AlanUncommon/anormal-vfx-pix
- **License:** MIT License

```text
MIT License

Copyright (c) 2026 anormalmath

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## 2. FunplayAI/funplay-cocos-mcp

- **Location:** `extensions/cocos-ui-importer/source/mcp/funplay/` (`server.js`, `project-context.js`, `utils.js`)
- **Source:** https://github.com/FunplayAI/funplay-cocos-mcp (v0.7.0, commit `d32b4034bc59d13c024f3bebcadeedee2e5fd521`)
- **License:** MIT License

```text
MIT License

Copyright (c) 2026 Funplay

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## Game Studio

The game workspace reuses Three.js and its OrbitControls, TransformControls and GLTFLoader modules under MIT. It uses Rapier 3D under Apache-2.0, idb-keyval under Apache-2.0, Lucide React under ISC and the bundled Feather MIT terms, and JSZip under MIT. The [notices](apps/studio/public/game-lab/NOTICE.txt) ship at /game-lab/NOTICE.txt. The offline game embeds its runtime licenses. The separately downloadable [Blender extension](tools/blender-link/addon/LICENSE) includes its GPL notice.

## Game agent assistance

The studio uses [three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh) 0.10.1 for visibility queries and [html-to-image](https://github.com/bubkoo/html-to-image) 1.11.13 to rasterize the standalone touch interface in an isolated preview. The server validates game actions with [Ajv](https://github.com/ajv-validator/ajv) 8.20.0. All three use the MIT license. Their full notices are included in [the game notices](apps/studio/public/game-lab/NOTICE.txt). The connector invokes an independently installed Codex CLI and does not redistribute it.

## Game Studio scene builder

The offline library contains 66 CC0 models from [KayKit](https://github.com/KayKit-Game-Assets) by Kay Lousberg, repackaged as self-contained GLBs. The level builder also adapts the Eller maze from [rot.js](https://github.com/ondras/rot.js) (BSD-3-Clause) and 2D [simplex-noise.js](https://github.com/jwagner/simplex-noise.js) (MIT). The installed [notices](apps/studio/public/game-lab/kay/NOTICE.txt) include upstream revisions and license texts. Exact model paths and blob IDs are in [the build manifest](tools/game-kit-sources.json).

## Local HTML game checks and exports

The optional local tools use [Playwright Core](https://github.com/microsoft/playwright) 1.66.0 under Apache-2.0, [pixelmatch](https://github.com/mapbox/pixelmatch) 8.0.0 under ISC, and [pngjs](https://github.com/pngjs/pngjs) 7.0.0 under MIT. The [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) 1.32.1, [esbuild](https://github.com/evanw/esbuild) 0.28.1, [parse5](https://github.com/inikulin/parse5) 8.1.1 and Ajv 8.20.0 are MIT-licensed. These tools run from npm dependencies on the host. Their package distributions include the notices. The checker uses a separately installed Edge browser. The local packer retains esbuild legal comments and appends the installed Three.js and Rapier license texts when bundling those libraries. Other content and dependencies of a user project require their own notices.
