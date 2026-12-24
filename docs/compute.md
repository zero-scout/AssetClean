# 算力接口 / Compute adapters

## 浏览器直连

画布右侧「AI 对话 → AI 设置」支持自带对话模型。浏览器会把选择的消息和上下文发给所选服务。配置保存在当前浏览器，公用机器用完后应清除。可用地址受 [CSP 允许列表](../packages/uiir/src/byok-origins.ts) 和服务商跨域策略限制。第三方模型可能收费。

## 在服务端接入

默认启动无需任何适配器。先用本地回显示例检查调用路径。它只返回字符数，进程重启会重置示例计数，不调用模型。

PowerShell

```powershell
$env:ASSETCLEAN_COMPUTE_MODULE = "./examples/compute/echo.mjs"
npm start
```

POSIX

```sh
ASSETCLEAN_COMPUTE_MODULE=./examples/compute/echo.mjs npm start
```

在本机注册自托管账号，创建画布并进入 AI 对话，发送一条消息。禁用示例时移除该环境变量并重启。容器内可使用绝对路径 `/app/examples/compute/echo.mjs`。

## SDK v1

The [TypeScript contract](../apps/server/src/compute.ts) and [echo example](../examples/compute/echo.mjs) are the integration points. Export a default factory returning a `ComputePlugin`. The server loads a trusted local file at startup. Treat it as privileged application code.

- Declare the supported features and report per-user allowances. Empty installs advertise no compute and return an empty task history.
- The host authenticates the session, checks same-origin requests, derives the account ID, limits request bodies and supplies an abort signal. Never read identity from a client-supplied payload.
- Implement `submit` for operations you enable. For chat return a reply and optional canvas actions. For assets return a job, then implement `list`, `get` and `file` scoped to the authenticated account. The current interface is defined in the [client types](../apps/studio/src/account/api.ts). Test lifecycle, failure and cancellation handling for each new operation.
- Before enabling a paid provider, enforce input validation, idempotency, rate and spend limits, accounting, cross-user isolation and data retention in your adapter. Keep credentials in the runtime secret store. Do not accept arbitrary provider addresses from the client or record prompts, uploads, session headers or credentials in logs.
- Implement `forget` to remove account-specific data. Release resources in `close`. The example is intended only for exercising the interface.

### Supported capabilities

| Operation | Feature | Job kind and payload |
| --- | --- | --- |
| images | generate | generate, image |
| edits | edit for reskin, recolor and button_state. Separate matting for matting and matting_mask. Both edit and upscale for upscale. | edit, image |
| layers / translate | layers / translate | matching job kind, media none, result contains the structured output |
| audio | audio for sfx, audio and a voices method for voice, both audio and music for music | audio, audio/mpeg |
| chat | chat | reply and optional actions, no job |

The allowance cost is the default point charge. Use the optional costs object for per-operation amounts. Explicit zero is free. Audio units are per 3 seconds of effects, 60 voice characters or 30 seconds of music. Implement voices to advertise speech. If unavailable leave that method out. Enforce every allowance on the server.

For matting_mask, return an edit job with task matting_mask or matting. The SDK presents both as matting for history. Return PNG only, with the original pixel width and height, preserving decoded 8-bit sRGB colors and changing only alpha. The host checks the PNG header against the job dimensions. The editor checks the original dimensions before replacement. The adapter must check color fidelity and validate the decoded file.

The request data is untrusted. Reject any attempt to supply upstream URLs or account identity. Keep configuration internal and return only public job data, safe structured results, user-facing errors and public voice descriptions. Verify ownership on list, get and file. The SDK filters job fields but cannot sanitize arbitrary nested results for you.

Assets use IDs matching ^aj_[a-f0-9]{24}$, unique across jobs. Return a valid Job on submit and every lookup. Return a PNG, WebP or JPEG for image results and MP3 for audio. Restrict result lookups to the job owner. Return no file when the owner differs, the result expired or the job has not finished. Use the server test for an end-to-end asset example. The submit signal covers the request only. An accepted queued task needs its own lifecycle.

SDK v1 does not provide a media model catalog, hosted video analysis, skill recipe generation or VFX forging. These functions do not become available when chat is enabled. The local frame and VFX tools run independently.

Run `npm run test -w @cocos-ui-studio/server` to verify the unconfigured and echo paths.
