# 自托管与恢复 / Self-hosting

## 本机启动

使用 Node.js 24 与 npm 11。工作目录为仓库根目录。首次运行、更新依赖或修改前端后重新构建。

```sh
npm ci --ignore-scripts
npm run build
npm start
```

访问 [http://127.0.0.1:8787/workbench](http://127.0.0.1:8787/workbench)。浏览器的本地项目与当前源绑定。地址、协议或端口不同，会看到各自的项目列表。服务端数据库由同一站点的登录用户共享，通过项目权限隔离数据。

## 开发预览

按上面步骤先构建一次，保持 npm start 在默认本机端口 8787 运行。另开一个终端，在仓库根目录运行 npm run dev。使用终端列出的 Vite 地址进入 /workbench。开发服务从本机后端核对版本并读取邮件、验证开关，仅在本机使用。完整 CSP、预压缩和生产引导请在 npm start 的地址验收。

## 容器

```sh
docker compose up --build -d
docker compose ps
docker compose down
```

容器以普通用户运行。浏览器访问地址不变，持久卷 `community` 挂载在 `/data`。常规停止保留卷。不要把生产目录或不受信任的 SQLite 文件挂进来。构建上下文只需当前仓库，请将凭据、个人工程和数据库存放在工作区之外。

## 配置

启动前在运行环境中设置。默认命令不自动加载项目根目录的环境文件。

| 环境变量 | 默认值 | 含义 |
| --- | --- | --- |
| HOST / PORT | 127.0.0.1 / 8787 | Node 监听地址和端口。Docker 仅把端口发布到宿主机回环地址。 |
| DATA_DIR | apps/server/community-data | 社区数据库、项目文件与本地发信目录。容器内为 /data。 |
| USER_QUOTA_MB / MAX_BLOB_MB | 1024 / 50 | 每账号空间与单个上传文件上限。 |
| PUBLIC_URL | 未设置 | 对外站点可信基础地址。部署时设置实际 HTTPS 地址。 |
| COOKIE_SECURE | 关闭 | HTTPS 站点设为 1。 |
| TRUST_PROXY | 关闭 | 仅在直连代理可信且隔离客户端直连后配置实际代理层数。 |
| SMTP_HOST / SMTP_PORT / SMTP_SECURE | 未启用 | 可选发信，安全模式为 tls 或 starttls。另配 SMTP_USER、SMTP_PASS 与 MAIL_FROM。 |
| ASSETCLEAN_COMPUTE_MODULE | 未启用 | 受信任的本地模块路径。见[适配器](compute.md)。 |

## 身份和网络

默认配置面向个人电脑。没有 SMTP 时注册不要求邮箱验证码，邮箱地址未验证。多人环境应先配置邮件和 HTTPS，限制注册来源和访问范围，检查会话与发信。切勿把本地发信目录、数据库或密钥当静态文件发布。站点无需官方服务密钥，不含生产支付、内测资格或运营后台。

本地自带模型请求由浏览器直接发往配置的模型地址，模型端需允许当前站点的跨域请求。严格 CSP 限制可连接的目标。仅在可信设备上保存个人密钥。配对地址属于临时授权，断开后再分享截图。

## 迁移和验证

先导出浏览器里的本地项目。停止服务，复制整个数据目录或持久卷，保留文件权限。服务器数据库与素材目录须一起备份。用副本在独立端口启动，检查登录、云端文件、共享与历史版本，确认无误后再换正式目录。社区版拒绝未识别的既有数据库。新增的计算适配器如果自行持久化文件，还需单独备份其存储。

## English checklist

Run the three commands above or use Docker Compose. A healthy instance returns `{"ok":true}` from [the health endpoint](http://127.0.0.1:8787/api/health). Local projects belong to a browser origin. Server projects live in the data directory. Keep loopback binding for personal use. Set a trusted HTTPS public URL, secure cookies, access restrictions and verified email delivery before inviting users. Stop the service before copying its entire volume and verify a restore on a separate port.
