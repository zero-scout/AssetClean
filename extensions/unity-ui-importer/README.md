# AssetClean AI · Unity UGUI 扩展（UPM 包）

`com.assetclean.ui-importer` 支持 Unity 2021.3+ / 2022.3 LTS / Unity 6（UGUI / TextMeshPro）：

1. **项目包与 PSD 导入 UGUI Prefab**：自动设置 `TextureImporter` 为 `Sprite` 并配置九宫格 `spriteBorder`，生成 `RectTransform`、`Image`、`Text` / `TextMeshProUGUI`、`Outline`、`Shadow`、`Button`。
2. **改稿增量重导**：通过 `AssetCleanNodeTag`（以及名称/路径兜底）匹配已有节点，保留你在 Unity 里手动挂载的脚本组件、自定义子节点与 `Prefabs` GUID。
3. **换皮回流**：导出现有 Prefab 为分层换皮包，修改贴图后检查全工程共享引用，备份原图并原地覆盖贴图文件（`.meta` GUID 不变）。
4. **本机 MCP 服务**：在 `Window -> AssetClean UI Studio` 打开窗口启动本机 `127.0.0.1` MCP 服务（8 个工具），一键写入 Claude Code（`.mcp.json`）或 Cursor（`.cursor/mcp.json`）配置。

## 安装方式

在 Unity 编辑器打开 `Window -> Package Manager -> + -> Add package from disk...`，选择本目录中的 `package.json`；或将本目录放入工程 `Packages/com.assetclean.ui-importer/`。
