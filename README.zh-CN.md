# AssetClean 社区版

[English](README.md) · [自托管](docs/self-host.md) · [算力接口](docs/compute.md) · [示例素材与品牌](ASSETS.md)

在浏览器里导入 PSD 或 PNG，编辑图层、换贴图、做特效和地形，再导出到 Cocos Creator 2.x / 3.x、Unity、Godot 或 Unreal。工作台还包含 3D 关卡编辑、自动试玩、回放与外部 Agent 配对。

## 让 AI 帮你安装

点击代码块右上角的复制按钮，把整段提示词发给能在你电脑上执行命令的 AI Agent，比如 Codex 或 Claude Code。

```text
请在这台电脑上安装并启动 AssetClean 社区版。
项目地址 https://github.com/zero-scout/AssetClean

1. 检查 Node.js 24 和 npm 11，优先用已有环境。
   用 Git 克隆到新目录，没装 Git 就下载 main 分支的 ZIP 并解压。
   保留已有项目和全局设置，无需登录或配置 API Key。
2. 在仓库根目录依次执行以下命令，遇到错误先排查。
   npm ci --ignore-scripts
   npm run build
3. 启动前设置 HOST=127.0.0.1。如果 8787 已占用，用 PORT
   指定空闲端口，别停掉已有服务。然后运行 npm start。
4. 打开 http://127.0.0.1:8787/workbench（按实际端口调整），
   验证工作台能加载。保持服务运行，告诉我访问地址、安装目录、
   如何停止和下次启动。如果没装好，请说明卡在哪一步。
```

## 三步启动

安装 Node.js 24 和 npm 11，在仓库根目录运行

```sh
npm ci --ignore-scripts
npm run build
npm start
```

打开[工作台](http://127.0.0.1:8787/workbench)，点「打开内置示例」，选中图层后按 Ctrl+D，保存再刷新，最后点「导出 Cocos 3.x」检查工程包。也可以运行 `docker compose up --build`，默认只监听本机。

## 从一个真实项目开始

1. 按[图层命名约定](docs/psd-naming.md)准备 PSD。没有 PSD 可以直接导入图片。
2. 已有工程想换图，可以先打开[换皮工坊](http://127.0.0.1:8787/studio/skin)导入贴图目录。需要运行时界面时再用 [Cocos 快照工具](tools/creator-skin-snapshot/README.md)。引擎回写前先保留原工程副本。
3. 本机保存使用浏览器存储。换浏览器、端口或清理数据前请导出备份。需要跨设备或多人协作时，注册自托管账号，再把项目上传到这台服务。
4. 云端算力默认关闭。可以在浏览器配置自己的对话模型，或由站点部署者接入[算力适配器](docs/compute.md)。自带模型使用第三方服务时可能产生费用，提交前请检查将要发送的内容。

[参与开发](CONTRIBUTING.md) · [安全说明](SECURITY.md) · [版本记录](CHANGELOG.md) · [后续计划](ROADMAP.md)

自有程序源码采用 [Apache-2.0](LICENSE)。品牌、演示素材与培训内容有[单独说明](ASSETS.md)。第三方组件和 Blender 插件分别见[组件声明](THIRD_PARTY_NOTICES.md)与[插件许可](tools/blender-link/addon/LICENSE)。
