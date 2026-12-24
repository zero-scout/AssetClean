# AssetClean Link

让 Blender 中的 Agent 或创作者把当前网格逐件送入网页。在 Blender 中保留可编辑源文件，在网页中布置场景和试玩。

## 首次连接

1. 在本机新建一个空目录。每个项目单独使用一个目录，只允许一个 Blender 实例写入。
2. 在 Blender 5.1 或更高版本的偏好设置里选择「从磁盘安装」，选中本 ZIP 并启用。保持内置 glTF 2.0 导出器可用。
3. 在 3D 视图按 N，打开 AssetClean 页签，选择这个目录。在物体模式选中一个网格，点击「发送活动物体」或开启「自动同步活动物体」。
4. 在桌面 Chrome 或 Edge 通过 HTTPS 或本机地址打开 AssetClean 3D 工作台，在 Blender 连接入口选中同一目录。网页只读此目录的索引与对应模型。接入已有目录时会读取其中全部已发送的物体。
5. 在 Blender 调整选中模型的网格或材质，结束编辑后切回物体模式。自动模式等待约 450 毫秒无新变更后导出。网页在前台约每 450 毫秒检查一次，后台会降频。部分外部贴图更新需要手动发送。

## 让 Agent 操作

可与已配对的 [DCC MCP Blender](https://github.com/dcc-mcp/dcc-mcp-blender/releases/tag/v0.2.32) 配合。扩展本身不启动 MCP 服务，不要求安装 AI 客户端，也不接收网页下发的脚本。用户指定目录并打开自动同步后，可让有权限的 Agent 执行以下步骤。

- 先检查场景，确认物体名、材质归属和共享关系。只对允许编辑的对象执行 `set_selection(object_names=["WheelFL"], mode="replace")`。
- 执行 `validate_mesh(object_name="WheelFL")`。几何验证失败则先报告原因，等待修正。
- 用 `set_material_color(material_name="Tire", color=[0.12, 0.28, 0.89, 1.0])` 更新示例材质。换成项目实际名称。共享材质会影响其他物体，先做独立副本或由用户确认。
- 等网页收到更新并检查画面，再继续下一个对象。不要只靠发送成功就认定画面正确。需要手动发送时，已在本机运行的受信 Blender 脚本也可调用 `bpy.ops.assetclean.push_active()`。

以上三个工具在 Blender 5.1.2 与 DCC MCP Blender 0.2.32 的隔离环境中以工具函数直接验证，未测试外部模型、第三方 HTTP 服务或云端连接。DCC MCP 需另行安装，未在此 ZIP 分发。

## 数据边界与排错

- 物体首次发送会获得自定义属性 `assetclean_link_id`。要跨会话保留 ID，请保存工程或另存副本。打开另一个工程后重新指定目录。关闭网页连接时，也应在 Blender 关闭自动同步。
- 导出当前静态网格，应用修改器、烘焙方向和缩放，按包围盒中心归零。动画、骨架、相机和灯光不随物体发送。网页端已有摆放由网页控制。Blender 删除源模型不会删除网页中的模型。
- 本机索引 `assetclean-link.json` 记录名称、版本、大小和 SHA-256。每个 ID 对应一个可覆盖的 GLB，每件最大 32 MiB，每个目录最多 128 件。不要在同步目录存放其他文件。无需上传 .blend。本扩展不会启动网络服务。
- 相同内容不会重复推送。若手动撤销后需恢复同一版模型，断开网页并重新配对。关闭浏览器标签后不会继续读取目录。

## 许可

此 Blender 扩展按 GPL-3.0-or-later 提供。源码与完整许可证分别在 ZIP 内的 `__init__.py` 和 `LICENSE`。详情见 [Blender 扩展文档](https://docs.blender.org/manual/en/latest/advanced/extensions/getting_started.html)。
