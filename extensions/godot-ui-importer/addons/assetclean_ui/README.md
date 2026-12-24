# AssetClean AI · Godot 4 插件（`addons/assetclean_ui`）

支持 Godot 4.x `Control` 界面系统：

1. **项目包 / PSD 导入 `.tscn` 场景**：生成原生 `Control`、`TextureRect`、`NinePatchRect`、`Label`（字号/颜色/对齐/描边/阴影）、`TextureButton` / `Button`（含 `StyleBoxTexture` 九宫格边距）。
2. **改稿增量重导**：通过 `metadata/cus_id` 与 `metadata/cus_managed` 保留你在 Godot 里挂载的 GDScript / C# 脚本、非托管子节点以及 `[connection]` 信号连接。
3. **换皮回流**：导出已有 `.tscn` 为换皮包（`template.json` + `images/` + PSD），支持检查全工程引用、备份原图到 `.godot/assetclean-ui/skin-backup/` 并原地覆盖贴图（保留 `.import` UID）。
4. **本机 MCP 服务**：在扩展面板启用仅监听 `127.0.0.1` 的 Streamable HTTP MCP 服务（8 个工具），支持 Claude Code（`.mcp.json`）和 Cursor（`.cursor/mcp.json`）。

## 安装方式

将 `addons/assetclean_ui/` 复制到你的 Godot 4 工程的 `res://addons/assetclean_ui/` 目录，然后在 `Project -> Project Settings -> Plugins` 中勾选启用 **AssetClean UI Studio**。
