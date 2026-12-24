# AssetClean AI · Unreal Engine (UMG) 插件

`AssetCleanUI` 支持 **Unreal Engine 5.3+（标准 UMG）**，覆盖从分层 PSD / 网页画布到 UMG `UWidgetBlueprint` 的完整生产、增量重导、换皮回流与本机 8 工具 MCP 工作流：

1. **项目包与 PSD 导入 UMG**：自动导入 `UTexture2D`（`TEXTUREGROUP_UI`、无 Mipmap、`TC_EditorIcon` 无损 RGBA8 UI、sRGB），按像素宽高自动换算 Slate 归一化九宫格 `FMargin`（`ESlateBrushDrawType::Box`），生成 `UCanvasPanel`、`UImage`、`UTextBlock`（字号/颜色/对齐/粗斜体/描边/阴影）与 4 态 `UButton`（Normal / Hovered / Pressed / Disabled）。
2. **改稿增量重导**：通过配套 `UAssetCleanManifestData` 记录节点 ID 与受控 Widget 映射，同名重导时原地更新已有 `UWidgetBlueprint`，完整保留蓝图 EventGraph、变量绑定（`bIsVariable`）、`OnClicked` 委托、自定义父类及手动新增子控件。
3. **无损换皮回流**：扫描已有 `UWidgetBlueprint` 引用的 `UTexture2D` 导出 `template.json` + 分层 PSD / 贴图；写回前通过 `AssetRegistry` 检查全工程共用引用，自动备份原图到 `Saved/AssetClean/SkinBackup/`，再原地覆盖重导纹理（资产路径与 UMG 引用不变）。
4. **UMG 反向导出回 Studio**：可将已有 `UWidgetBlueprint` 导出为 `umg-spec.json` + PNG 贴图目录，直接拖入 AssetClean Studio 网页画布编辑或二次换皮。
5. **本机 8 工具 MCP 服务**：在菜单 `Tools -> AssetClean UI Studio` 打开面板启动 `127.0.0.1` 本机 MCP 服务（`assetclean-unreal`），一键写入 Claude Code（`.mcp.json`）或 Cursor（`.cursor/mcp.json`）配置。

## 安装方式

1. 将下载的 `assetclean-unreal-plugin.zip` 解压到 UE 工程根目录下的 `Plugins/AssetCleanUI/`（确保 `Plugins/AssetCleanUI/AssetCleanUI.uplugin` 存在）；
2. 右键 `.uproject` 执行 **Generate Visual Studio project files** 并编译，或直接打开工程由编辑器提示编译插件；
3. 在编辑器菜单 `Tools -> AssetClean UI Studio` 打开面板即可使用。

> 说明：导入网页导出的 `.zip` 工程包、增量更新 UMG、导入 `.zip` 换皮包与本机 MCP 均为原生 C++ 实现；仅直接解析 `.psd` 原始文件或生成分层换皮 `.psd` 时会通过内置 `Resources/Bridge/psd-bridge.cjs` 调用本机 Node.js（Node >= 18）。
