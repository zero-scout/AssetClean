# AssetClean AI · Cocos Creator 2.x 扩展

支持 Cocos Creator **2.4.x**：

1. **PSD / 项目包导入 Prefab**：读取分层 PSD 或网页工作台导出的 `.zip` 项目包，生成原生 `cc.Node`、`cc.Sprite`（含九宫格 `borderTop/Right/Bottom/Left`）、`cc.Label`（含 `cc.LabelOutline`）、`cc.Button` 与 `.png.meta` / `.fnt.meta`。
2. **改稿增量重导**：按 `cc.PrefabInfo.fileId`（`cus-<nodeId>`）匹配已有节点，保留你在 Cocos 里额外挂载的用户脚本组件和子节点。
3. **已有 Prefab 换皮回流**：导出 `template.json` + 分层 PSD，美术改图或网页换图后先预览影响范围，再备份原图并原地覆盖 PNG（UUID 不变）。
4. **本机 MCP 服务**：在扩展面板启用本机 `127.0.0.1` HTTP MCP 服务（8 个工具），支持 Claude Code / Cursor 直接调用。

## 安装方式

将本目录复制到 Cocos Creator 2.x 工程下的 `packages/cocos2x-ui-importer/`（若开启全局扩展，也可放到 `~/.CocosCreator/packages/cocos2x-ui-importer/`），重启或刷新编辑器即可在菜单 `Developer -> AssetClean UI (2.x)` 打开面板。
