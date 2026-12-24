# 来自 Funplay 的 MCP 服务端代码

这三个文件取自 [Funplay MCP for Cocos](https://github.com/FunplayAI/funplay-cocos-mcp)（MIT 许可，许可证原文见 `LICENSE`），版本 0.7.0，提交 `d32b4034bc59d13c024f3bebcadeedee2e5fd521`：

| 文件 | 原文件 | 改动 |
| --- | --- | --- |
| `server.js` | `lib/server.js` | 服务标识（`serverId`）、给 AI 的说明（`instructions`）、日志前缀改成可配置，默认是 Cocos UI Studio 的 |
| `project-context.js` | `lib/project-context.js` | 项目标识由调用方传入，不再引用 `lib/config.js`；结果元数据的键改为 `cocos-ui-studio/context` |
| `utils.js` | `lib/utils.js` | 无 |

其余都是原样：Streamable HTTP（JSON 响应，不开 SSE）、协议版本协商、`Accept`/`Origin` 校验、按项目区分的地址 `/mcp/project/<项目标识>/`、端口被占用时顺延。

工具列表、配置、面板是本扩展自己的（`../tools.js`、`../service.js`），没有用 Funplay 的 106 个通用编辑器工具；需要通用编辑器操作时可以另外装 Funplay，两个 MCP 服务可以同时用。

更新方法：用新版本的这三个文件替换，再按上表重新做一遍改动（每处改动在代码里都有“改动：”注释）。
