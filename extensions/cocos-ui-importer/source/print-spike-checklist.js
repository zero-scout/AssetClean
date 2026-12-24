'use strict';

console.log(`Cocos UI Importer Spike checklist
1. 在 Cocos Creator 3.8.8 的干净项目复制 extensions/cocos-ui-importer/。
2. 在 Extension Manager 启用并刷新扩展，打开 Develop > Cocos UI Studio > 打开面板（导入 / 换皮）。
3. 先点击“运行只读 Spike”，确认 query-ready、query-asset-info 和 runtime probe 日志。
4. 确认无误后填写专用 fixture PNG，显式点击“安全 PNG + Prefab Spike”。
5. 核对唯一 URL 下 import-asset 返回值；若 PNG 只有 Texture2D，核对 save-asset-meta(type=sprite-frame) 与 reimport 后的 `@f9941` UUID。
6. 核对 scene/execute-scene-script 创建 Node/UITransform/Sprite/Label/Button 的返回值，Button 文字必须是独立 Label 子节点。
7. 核对固定 CocosUiActionLogger 脚本编译、Button.clickEvents 和 smoke test 日志。
8. 核对 cce.Prefab.createPrefabAssetFromNode 调用结果，并再次 query-asset-info 复核 Prefab；失败时保留真实错误。
`);
