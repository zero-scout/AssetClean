<a id="assetclean-community"></a>

# AssetClean 社区版

[官网](https://aclean.cc/) · [English](README.en.md) · [让 AI 帮你安装](#让-ai-帮你安装) · [MCP 接入与工具清单](#mcp) · [自托管](docs/self-host.md) · [算力接口](docs/compute.md) · [示例素材与品牌](ASSETS.md)

在浏览器里导入 PSD 或 PNG，编辑图层、换贴图、做特效和地形，再导出到 Cocos Creator 2.x / 3.x、Unity、Godot 或 Unreal。工作台还包含 3D 关卡编辑、自动试玩、回放与外部 Agent 配对。

![换皮工坊中的原图与替换效果](apps/studio/src/workbench/updates/skin.webp)

<a id="install-with-an-ai-agent"></a>

## 让 AI 帮你安装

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

<a id="run-locally"></a>

## 三步启动

安装 Node.js 24 和 npm 11，在仓库根目录运行

```sh
npm ci --ignore-scripts
npm run build
npm start
```

打开[工作台](http://127.0.0.1:8787/workbench)，点「打开内置示例」，选中图层后按 Ctrl+D，保存再刷新，最后点「导出 Cocos 3.x」检查工程包。也可以运行 `docker compose up --build`，默认只监听本机。

<a id="what-you-get"></a>

## 从一个真实项目开始

1. 按[图层命名约定](docs/psd-naming.md)准备 PSD。没有 PSD 可以直接导入图片。
2. 已有工程想换图，可以先打开[换皮工坊](http://127.0.0.1:8787/studio/skin)导入贴图目录。需要运行时界面时再用 [Cocos 快照工具](tools/creator-skin-snapshot/README.md)。引擎回写前先保留原工程副本。
3. 本机保存使用浏览器存储。换浏览器、端口或清理数据前请导出备份。需要跨设备或多人协作时，注册自托管账号，再把项目上传到这台服务。
4. 云端算力默认关闭。可以在浏览器配置自己的对话模型，或由站点部署者接入[算力适配器](docs/compute.md)。自带模型使用第三方服务时可能产生费用，提交前请检查将要发送的内容。

## MCP

[查看官网的 MCP 提示词示例](https://aclean.cc/learn/l11-mcp-prompts)

把自己的 AI Agent 接到画布、游戏或引擎工程里。[官网工作台](https://aclean.cc/workbench)需登录后配对。连接时保持网页打开，配对地址只给你信任的客户端，用完断开。外部模型费用按你自己的服务计费。

| 从哪里连接 | 能让 Agent 做什么 |
| --- | --- |
| **2D 画布 → AI 对话 → 连接我的 Agent** | 复制接入指令或 MCP JSON。读取画板、图层和选区，选用界面预设，创建控件、对齐、改名，在聊天面板收发消息。一次批量修改可以用 Ctrl+Z 撤销。 |
| **[3D 游戏工作台](apps/studio/public/game-lab/quickstart.md) → 连接 Agent** | 复制通用 JSON 或 Codex TOML 配置。看着 Agent 查找模型、搭关卡、调规则、自动试玩。改完可以用同一组输入回放对比。取景需要你主动授权。 |
| **游戏引擎 → AssetClean 插件 → MCP** | 在引擎里开启本机服务，按面板地址连接。先查看工程和 PSD 图层，再导入界面或检查换皮差异，确认后写回。 |
| **[本机 HTML 小游戏](tools/game-check.mjs)** | 用 `node tools/game-check.mjs --mcp ./index.html` 启动 stdio 服务。通过离线 Edge 检查桌面、手机横屏和竖屏的启动表现。按需加 `--play` 允许交互试玩、`--images` 允许截图或 `--pack` 开启打包。 |

配对后，可以直接把这句话发给 Agent 试试。

> 先读取选区。如果选中了三个按钮，就把它们的底边对齐，保留原来的文字和尺寸。选区不对就先告诉我，别动其他图层。

<details>
<summary>查看 MCP 工具清单和五个引擎插件的安装说明</summary>

- **画布** — `get_canvas_state`、`list_ui_presets`、`apply_canvas_actions`。画布和 3D 工作台都支持 `wait_user_message` 和 `send_chat_message`。
- **3D** — `get_scene_state`、`get_game_guidance`、`apply_scene_actions`、`get_game_view`、`test_gameplay`。修改前先读取最新场景版本。自动试玩未找到路线时，可以手动复核。
- **本机 HTML** — `check_web_game`、`play_web_game`、`pack_web_game`。启动检查通过后仍需实际试玩。
- **[Cocos Creator 2.x](extensions/cocos2x-ui-importer/README.md) · [3.x](extensions/cocos-ui-importer/README.md) · [Unity](extensions/unity-ui-importer/README.md) · [Godot](extensions/godot-ui-importer/addons/assetclean_ui/README.md) · [Unreal](extensions/unreal-ui-importer/README.md)** 均在 `127.0.0.1` 提供以下 8 个工具。

| 操作 | 工具 |
| --- | --- |
| 读取工程信息、列出界面资源 | `get_studio_info`、`list_prefabs` |
| 预览 PSD、导入 PSD 或工程包 | `preview_psd`、`import_psd`、`import_package` |
| 导出换皮 PSD、检查变更、写回贴图 | `export_skin_psd`、`check_skin_psd`、`apply_skin_psd` |

写回前请备份工程。[Blender 同步插件](tools/blender-link/addon/README.md)可配合另行安装的 DCC MCP Blender 使用。

</details>

<a id="develop"></a>

[参与开发](CONTRIBUTING.md) · [安全说明](SECURITY.md) · [版本记录](CHANGELOG.md) · [后续计划](ROADMAP.md)

自有程序源码采用 [Apache-2.0](LICENSE)。品牌、演示素材与培训内容有[单独说明](ASSETS.md)。第三方组件和 Blender 插件分别见[组件声明](THIRD_PARTY_NOTICES.md)与[插件许可](tools/blender-link/addon/LICENSE)。
