# Cocos UI Importer（Cocos Creator 3.8.x）

Cocos UI Studio 的编辑器扩展，三件事：

- **导入**：读取已解压的项目包（UIIR v1/v2），在 Cocos Creator 编辑器进程内导入资源、生成节点树并保存原生 Prefab。**同一个项目再次导入会更新同一个 Prefab**，不从外部拼接 `.prefab`/`.meta` 文件。
- **换皮**：导出选定的 Creator 3.x UI Prefab，保留可读的 SpriteFrame 布局和原图映射。美术可用 PSD 或网页工坊改图，程序在插件中检查后写回可用的 PNG。详见[换皮指南](../../docs/skin.md)。
- **MCP 服务**：在编辑器进程里开一个本机 HTTP MCP 服务，让 Claude Code、Cursor 等 AI 客户端调用导入和换皮。

## 安装

先在仓库根目录运行 `npm run build:extension`，生成 `dist/psd-core.cjs`（导入设计稿和换皮用的 PSD 读写代码，打包了 ag-psd 等开源库，许可证见 `dist/THIRD_PARTY_LICENSES.txt`）和 `dist/docs/`（MCP 给 AI 读的两份说明）。然后把本目录复制到目标 Cocos Creator 3.8.x 工程：

```text
<cocos-project>/extensions/cocos-ui-importer/
```

在扩展管理器里刷新/启用后，菜单入口为 `Develop > Cocos UI Studio > 打开面板（导入 / 换皮 / MCP）`。面板从上往下：导入（“选择 PSD”直接选设计稿，或“选择文件夹”选项目包目录）、换皮、AI 助手（MCP）。面板会记住上次填的路径。

## 导入流程

1. 严格校验 manifest、UIIR、资源路径和真实文件路径，拒绝路径穿越、目录联接逃逸和缺失文件。
2. 目标目录固定为 `db://assets/cocos-ui-studio/<项目名>/`，Prefab 为 `<项目名>.prefab`（项目名保留中文）。
   - 不存在 → **新建**；
   - 存在且根节点 fileId 以 `cus-` 开头（本工具生成）→ **更新**；
   - 存在但不是本工具生成 → 不覆盖，导入到 `<项目名>-<run-id>/` 新目录。
3. 资源同步：不存在就 `import-asset`；内容变了就 `save-asset` 原地覆盖（UUID、meta 保留）；没变就跳过。
   - 图片切成 `sprite-frame`，九宫格边距写入 SpriteFrame 子资源 meta；
   - 位图字体先导入图集 PNG 再导入 `.fnt`，得到 `cc.BitmapFont`。
4. 贴图目录 `assets/` 下建自动图集 `auto-atlas.pac`（内容与 Cocos 自带模板相同，单张上限改为 2048）；已存在就不动，保留用户改过的设置。
5. 导入/更新固定回调脚本 `db://assets/cocos-ui-studio/CocosUiActionLogger.ts`，等待编译完成。
6. 场景脚本 `buildUiirPrefab` 在后台生成 Prefab 数据（主进程轮询，避开单次调用超时）：
   - 节点 fileId 固定为 `cus-<节点 id>`，组件为 `cus-<节点 id>-<角色>`（transform/opacity/sprite/label/outline/button/logger）；
   - 更新时先复制已有 Prefab（`cc.instantiate(prefab.data)`），按 fileId 找到节点，只改我们管理的属性；
   - 用户在 Cocos 里加的组件、子节点原样保留，子节点留在原来的相对位置；
   - 设计稿删掉的节点移除；节点上有用户内容时保留并提示；
   - Sprite：SpriteFrame、`sizeMode=CUSTOM`、九宫格用 `SLICED`；
   - Label：内容、字号、行高、颜色、对齐、粗/斜体、描边（3.8 内置描边，旧版用 LabelOutline）、位图字体；
   - Button：有状态图用 SPRITE 过渡（normal/pressed/hover/disabled），否则 SCALE；挂固定回调，保留用户加的其他点击事件。
7. 首次 `create-asset`、之后 `save-asset` 写入同一个 `.prefab`，再用 `query-asset-info` 确认 `cc.Prefab`、`invalid=false`、UUID 不变。
8. 列出设计稿已不再使用的旧资源（不删除）。

返回报告格式为 `cocos-ui-studio/cocos-import-report` v2：`mode`（create/update/new-namespace）、Prefab UUID 前后对比、每个资源的状态（created/updated/unchanged）、节点增删改计数、保留的用户节点/组件数、警告和错误。面板会先显示中文摘要。


## 换皮流程

没有已有 Prefab 时，可直接在网页工坊选星港示例或普通贴图目录。代码创建的 UI 可在浏览器开发预览中选择采集单帧快照。示例、普通贴图和快照都不能用于引擎原位写回。

**换皮工程包**可拖回网页继续编辑。**引擎更新包**只包含已映射到原 Prefab 的改图和差量清单，由本插件检查后应用。**普通素材包**用于核对路径并人工替换文件。一次预检通过后，写回前仍会核对当前源图是否改变。旧包缺少原图校验信息时请人工核对。

1. `export-skin-psd(prefab, parentDir)`：在 `parentDir` 下新建 `<Prefab名>_换皮/`（已存在就 `_2`、`_3`）。
   - 场景脚本 `describePrefabForSkin` 实例化 Prefab，算出每个节点在画布上的位置（左上为原点）、Sprite 用的图、图里的区域（`rect`/`rotated`/`originalSize`/`offset`）、九宫格边距、颜色；
   - 原图复制到 `images/<uuid>.png`，写 `template.json`；`dist/psd-core.cjs` 生成 `<Prefab名>.psd`。
2. `check-skin-psd(psd 或 zip)`：网页编辑器导出的换皮包 `.zip`（或解压后的文件夹）直接读 `skin.json`（只解 `skin.json` 和 `images/*.png`，路径不合法拒绝）；PSD 则在 PSD 所在文件夹（或上一级）找 `template.json`，逐个图层和原图对比（差异 ≤ 2 视为未改），把改过的节点反算回原图区域（九宫格、缩放、图集旋转），打成临时换皮包 `<工程>/temp/cocos-ui-studio/skin-pack/<时间>/`。不改工程。
3. `apply-skin-psd(psd 或 zip)`：检查后调用 `apply-skin(换皮包目录)`：
   - 每张图先核对工程里的当前文件：等于新图 → 跳过；不等于导出时的原图（`sourceHash`）→ 报错跳过，不覆盖别人的改动；
   - 原图备份到 `<工程>/temp/cocos-ui-studio/skin-backup/<时间>/`（保持目录结构，附 `backup.json`）；
   - `save-asset` 原地覆盖，确认 UUID 不变。meta 和 Prefab 都不改。


## 直接导入 PSD

`import-psd(psd, options)` 先用 `dist/psd-core.cjs` 把 PSD 转成项目包，放在 `<工程>/temp/cocos-ui-studio/psd-package/<项目名>/`，再走上面的导入流程；PSD 旁边的 `<PSD名>.rules.json` 自动使用。`preview-psd(psd, options)` 只读 PSD：返回会生成的节点、统计、提示、目标 Prefab 是否已存在，以及按导入规则写法列出的图层路径。`options`：`name`、`keepHidden`、`rulesFile`（`false` 表示不用规则文件）、`layerNames`（额外规则）。

## MCP 服务

- `source/mcp/service.js`：启动/停止、端口（按工程路径算，20000–29999，被占用时顺延）、开关（`<工程>/local/cocos-ui-studio/mcp.json`）、写 AI 客户端配置（`.mcp.json`、`.cursor/mcp.json`，保留已有的其他服务）；
- `source/mcp/tools.js`：8 个工具（`get_studio_info`、`list_prefabs`、`preview_psd`、`import_psd`、`import_package`、`export_skin_psd`、`check_skin_psd`、`apply_skin_psd`），一次只跑一个；结果是 `source/summaries.js` 的中文摘要（和面板一样）+ 结构化数据；
- `source/mcp/funplay/`：取自 [Funplay MCP for Cocos](https://github.com/FunplayAI/funplay-cocos-mcp) 的 HTTP 协议代码（MIT，许可证和改动说明在该目录）；
- 扩展消息：`mcp-status`、`mcp-start`（`{ remember }`，默认记住开关）、`mcp-stop`、`mcp-write-client-config`（`claude` 或 `cursor`）。


## 按钮回调

导入时会执行一次固定回调 smoke test，Cocos 日志输出：

```text
[CocosUiStudio] button clicked: <node-id>; node=<node-name>
```

这只是示例回调；业务事件请在 Cocos 里加，再次导入会保留。

## 开发者工具（实机 Spike）

面板“开发者工具”里保留一期的只读/安全 Spike。也可在专用验证工程中设置：

```powershell
$env:COCOS_UI_STUDIO_SPIKE='probe' # 或 safe-import
$env:COCOS_UI_STUDIO_SPIKE_SOURCE='E:\work\cocos-ui-spike\import-fixture\assets\button.png'
```

## 测试

无需安装 Cocos：

```powershell
node --test tests/mapping.test.cjs tests/importer.test.cjs tests/scene.test.cjs tests/skin.test.cjs tests/mcp.test.cjs
```

覆盖坐标映射、路径安全、新建/更新/新目录三种导入模式、资源跳过与覆盖、九宫格 meta、位图字体导入顺序、fileId 固定、用户组件/节点保留、删除节点的保护，换皮写回的备份、跳过和防覆盖，以及 MCP 服务（用官方 MCP SDK 客户端连：工具列表和标注、参数错误、来源/工程检查、排队、开关和客户端配置；`mcp.test.cjs` 需要仓库根目录的 node_modules）。

## 文件说明

- `source/uiir-reader.js`：项目包读取与安全校验。
- `source/mapping.js`：无 Cocos 依赖的 UIIR → 节点计划映射。
- `source/importer.js`：唯一的 Editor API 适配层：资源同步、导入模式判断、Prefab 写入、直接导入 PSD、换皮导出/写回和报告。
- `source/summaries.js`：结果的中文摘要（面板和 MCP 共用）。
- `source/mcp/`：MCP 服务（见上）。
- `source/scene.js`：场景脚本：生成/合并 Prefab 数据，读取 Prefab 的换皮信息。
- `source/panels/default/index.js`：面板（导入、换皮、MCP 三栏）。
- `dist/`：`npm run build:extension` 生成，不进版本库。
- `source/templates/CocosUiActionLogger.ts`：固定按钮日志脚本。
- `tests/`：Node mock 测试。

官方 API 参考：

- https://docs.cocos.com/creator/3.8/manual/en/editor/extension/readme.html
- https://docs.cocos.com/creator/3.8/manual/en/editor/extension/scene-script.html
- https://docs.cocos.com/creator/3.8/manual/en/editor/extension/messages.html
- https://docs.cocos.com/creator/3.8/manual/en/ui-system/components/editor/button.html
