// 零依赖 Chrome/Edge DevTools Protocol (CDP) 轻量封装，给 demo-kit 生成 PSD 与网页截图使用。
// 基于 Node 22+ 原生 fetch 与全局 WebSocket，无需安装 playwright。

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function findBrowserExecutable() {
  if (process.env.CUS_CHROMIUM && fs.existsSync(process.env.CUS_CHROMIUM)) {
    return process.env.CUS_CHROMIUM;
  }
  const pwRoot = path.join(process.env.LOCALAPPDATA ?? "", "ms-playwright");
  if (fs.existsSync(pwRoot)) {
    const dirs = fs.readdirSync(pwRoot)
      .filter((name) => /^chromium(_headless_shell)?-\d+$/.test(name))
      .sort((a, b) => Number(b.split("-").pop()) - Number(a.split("-").pop()));
    for (const dir of dirs) {
      for (const rel of [
        "chrome-headless-shell-win64/chrome-headless-shell.exe",
        "chrome-win/chrome.exe",
        "chrome-win64/chrome.exe",
      ]) {
        const hit = path.join(pwRoot, dir, rel);
        if (fs.existsSync(hit)) return hit;
      }
    }
  }
  for (const candidate of [
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  ]) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error("未找到可用的 Chromium / Edge / Chrome 浏览器，请设置 CUS_CHROMIUM 环境变量");
}

function waitForDevToolsPort(proc, userDataDir, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    let resolved = false;
    let logs = "";
    const finish = (port) => {
      if (resolved) return;
      resolved = true;
      clearInterval(poll);
      clearTimeout(timer);
      resolve(port);
    };
    const fail = (err) => {
      if (resolved) return;
      resolved = true;
      clearInterval(poll);
      clearTimeout(timer);
      reject(err);
    };
    const onChunk = (chunk) => {
      const text = chunk.toString("utf8");
      logs += text;
      const match = /DevTools listening on ws:\/\/[^:]+:(\d+)\//.exec(text);
      if (match) finish(Number(match[1]));
    };
    proc.stdout?.on("data", onChunk);
    proc.stderr?.on("data", onChunk);
    proc.once("exit", (code) => {
      fail(new Error(`浏览器提前退出（code=${code}）：${logs.slice(0, 600)}`));
    });
    const activePortFile = path.join(userDataDir, "DevToolsActivePort");
    const poll = setInterval(() => {
      try {
        const firstLine = fs.readFileSync(activePortFile, "utf8").split(/\r?\n/)[0]?.trim();
        const port = Number(firstLine);
        if (Number.isFinite(port) && port > 0) finish(port);
      } catch (error) {
        // Windows 下 Chrome 写入端口文件时可能短暂持有独占锁。
        if (error.code !== "ENOENT" && error.code !== "EBUSY") fail(error);
      }
    }, 100);
    const timer = setTimeout(() => {
      fail(new Error(`等待 DevTools 端口超时（${timeoutMs}ms）：${logs.slice(0, 600)}`));
    }, timeoutMs);
  });
}

async function openPageWebSocket(port) {
  for (let i = 0; i < 40; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (res.ok) {
        const list = await res.json();
        const page = list.find((item) => item.type === "page" && item.webSocketDebuggerUrl);
        if (page) return page.webSocketDebuggerUrl;
      }
    } catch {
      // 等待 HTTP 端点就绪
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  const created = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" });
  const target = await created.json();
  if (!target.webSocketDebuggerUrl) throw new Error("无法创建浏览器页面目标");
  return target.webSocketDebuggerUrl;
}

export async function launchCdp({ width = 1280, height = 720, executablePath = findBrowserExecutable(), extraArgs = [] } = {}) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cus-cdp-"));
  const args = [
    "--headless=new",
    "--remote-debugging-port=0",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-gpu",
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    "--hide-scrollbars",
    "--mute-audio",
    `--window-size=${width},${height}`,
    `--user-data-dir=${userDataDir}`,
    ...extraArgs,
    "about:blank",
  ];
  const proc = spawn(executablePath, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });

  let ws;
  try {
    const port = await waitForDevToolsPort(proc, userDataDir);
    const wsUrl = await openPageWebSocket(port);
    ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", (ev) => reject(new Error(`CDP WebSocket 连接失败：${ev.message ?? "unknown"}`)), { once: true });
    });
  } catch (err) {
    try {
      if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(proc.pid), "/T", "/F"], { stdio: "ignore" });
      else proc.kill("SIGKILL");
    } catch { /* ignore */ }
    fs.rmSync(userDataDir, { recursive: true, force: true });
    throw err;
  }

  let nextId = 1;
  const pending = new Map();
  const listeners = new Map();

  ws.addEventListener("message", (event) => {
    const msg = JSON.parse(String(event.data));
    if (msg.id !== undefined) {
      const entry = pending.get(msg.id);
      if (!entry) return;
      pending.delete(msg.id);
      if (msg.error) entry.reject(new Error(`CDP ${entry.method} 失败: ${msg.error.message}`));
      else entry.resolve(msg.result);
      return;
    }
    if (msg.method) {
      const set = listeners.get(msg.method);
      if (set) {
        for (const fn of set) fn(msg.params);
      }
    }
  });

  ws.addEventListener("close", () => {
    for (const entry of pending.values()) entry.reject(new Error("CDP 连接已关闭"));
    pending.clear();
  });

  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { method, resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });

  const once = (method, timeoutMs = 30000) => new Promise((resolve, reject) => {
    const set = listeners.get(method) ?? new Set();
    listeners.set(method, set);
    const timer = setTimeout(() => {
      set.delete(handler);
      reject(new Error(`等待 CDP 事件 ${method} 超时`));
    }, timeoutMs);
    const handler = (params) => {
      clearTimeout(timer);
      set.delete(handler);
      resolve(params);
    };
    set.add(handler);
  });

  await send("Page.enable");
  await send("Runtime.enable");
  await send("DOM.enable");
  await send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  });

  const evalJs = async (expression) => {
    const res = await send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      const detail = res.exceptionDetails.exception?.description || res.exceptionDetails.text || "JS 异常";
      throw new Error(`页面脚本执行失败: ${detail}`);
    }
    return res.result?.value;
  };

  const goto = async (url) => {
    const loaded = once("Page.loadEventFired", 30000).catch(() => null);
    await send("Page.navigate", { url });
    await loaded;
    for (let i = 0; i < 40; i += 1) {
      const ready = await evalJs("document.readyState");
      if (ready === "complete") break;
      await new Promise((r) => setTimeout(r, 50));
    }
  };

  const setHtml = async (html) => {
    const { frameTree } = await send("Page.getFrameTree");
    await send("Page.setDocumentContent", { frameId: frameTree.frame.id, html });
  };

  const setFiles = async (selector, files) => {
    const resolved = files.map((file) => path.resolve(file));
    const { root } = await send("DOM.getDocument", { depth: -1 });
    const { nodeId } = await send("DOM.querySelector", { nodeId: root.nodeId, selector });
    if (!nodeId) throw new Error(`找不到文件输入元素: ${selector}`);
    await send("DOM.setFileInputFiles", { nodeId, files: resolved });
  };

  const screenshotPng = async () => {
    const { data } = await send("Page.captureScreenshot", { format: "png" });
    return Buffer.from(data, "base64");
  };

  const close = async () => {
    try { await send("Browser.close"); } catch { /* ignore */ }
    try { ws.close(); } catch { /* ignore */ }
    if (proc.exitCode === null) {
      try {
        if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(proc.pid), "/T", "/F"], { stdio: "ignore" });
        else proc.kill("SIGKILL");
      } catch { /* ignore */ }
    }
    for (let i = 0; i < 6; i += 1) {
      try {
        fs.rmSync(userDataDir, { recursive: true, force: true });
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 150));
      }
    }
  };

  return { send, evalJs, goto, setHtml, setFiles, screenshotPng, close };
}
