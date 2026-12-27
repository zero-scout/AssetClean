import { api, type Status } from "./api";
import { boot } from "../state/boot";

let account: number | null = null;
export function visibleCopy(value: { cloud?: { accountId?: number } }) {
  return account === null || !value.cloud || value.cloud.accountId === account;
}

// 页面隐藏时也要锁定 body 上的弹窗与全局快捷键。切号后由服务端重新选择入口。
export function watchSession(initial: Status, update?: (value: Status) => void) {
  let serial = 0;
  let timeout = 0;
  let locked = false;
  const notice = document.createElement("p");
  notice.textContent = "正在核验访问权限，请保持网络连接…";
  notice.setAttribute("role","status");
  function lock() {
    ++serial;
    locked = true;
    document.body.inert = true;
    document.body.hidden = true;
    document.documentElement.append(notice);
  }
  function prevent(event: Event) {
    if (locked) { event.preventDefault(); event.stopImmediatePropagation(); }
  }
  async function check() {
    const attempt = ++serial;
    const next = await api<Status>("beta/status").catch(() => null);
    if (attempt !== serial || document.hidden) return;
    if (!next) {
      lock();
      timeout = window.setTimeout(check, 4000);
      return;
    }
    if (next.account !== initial.account || next.verified !== initial.verified || next.allowed !== initial.allowed || !next.closed) {
      lock();
      if (initial.allowed && !next.allowed) location.replace("/beta");
      else location.reload();
      return;
    }
    update?.(next);
    locked = false;
    notice.remove();
    document.body.hidden = false;
    document.body.inert = false;
    window.clearTimeout(timeout);
    timeout = window.setTimeout(check, 10000);
  }
  const pageshow = (e: PageTransitionEvent) => { if(e.persisted) void check(); };
  const visibility = () => { if(document.hidden) lock(); else void check(); };
  const keys = ["keydown","keyup","paste","drop","click","submit"];
  keys.forEach(key=>window.addEventListener(key,prevent,true));
  window.addEventListener("pagehide", lock);
  window.addEventListener("pageshow", pageshow);
  window.addEventListener("offline", lock);
  window.addEventListener("online", check);
  window.addEventListener("focus", check);
  document.addEventListener("visibilitychange",visibility);
  timeout = window.setTimeout(check, 10000);
  return () => {
    ++serial;
    clearTimeout(timeout);
    notice.remove();
    document.body.hidden = false;
    document.body.inert = false;
    keys.forEach(key=>window.removeEventListener(key,prevent,true));
    window.removeEventListener("pagehide", lock);
    window.removeEventListener("pageshow", pageshow);
    window.removeEventListener("offline", lock);
    window.removeEventListener("online", check);
    window.removeEventListener("focus", check);
    document.removeEventListener("visibilitychange",visibility);
  };
}

// 公测允许断网继续处理本地项目。只有服务器明确恢复封闭访问才锁定旧标签页。
function watchChannel() {
  let pending = false;
  let locked = false;
  async function check() {
    if (pending || locked || document.hidden || !navigator.onLine) return;
    pending = true;
    const value = await api<Status>("beta/status").catch(() => null);
    pending = false;
    if (value?.closed !== true) return;
    locked = true;
    document.body.inert = true;
    document.body.hidden = true;
    const notice = document.createElement("p");
    notice.setAttribute("role", "alert");
    notice.textContent = "已恢复封闭内测。请重新核验访问权限，已保存在本机的项目将继续保留。";
    const leave = document.createElement("button");
    leave.type = "button";
    leave.textContent = "重新核验";
    leave.addEventListener("click", () => location.reload());
    notice.append(leave);
    document.documentElement.append(notice);
    leave.focus();
  }
  window.addEventListener("pageshow", check);
  window.addEventListener("online", check);
  window.addEventListener("focus", check);
  document.addEventListener("visibilitychange", check);
  window.setInterval(check, 60000);
}

export async function enterStudio() {
  const initial = await api<Status>("beta/status").catch(() => null);
  if (!initial || typeof initial.closed !== "boolean" || initial.channel !== boot.channel
      || (boot.channel && initial.closed) || (!boot.channel && boot.release === "beta" && !initial.closed)) {
    const retry = document.getElementById("boot-retry");
    if (retry?.firstChild) {
      retry.firstChild.textContent = "无法核验访问权限。请检查连接后刷新。";
      retry.dataset.show = "1";
    } else document.getElementById("root")!.textContent = "无法核验访问权限。请检查连接后刷新。";
    return false;
  }
  if (!initial.closed) {
    if (boot.channel === "public-beta") watchChannel();
    return true;
  }
  if (initial.allowed !== true || !Number.isSafeInteger(initial.account) || !initial.account) { location.replace("/beta"); return false; }
  account=initial.account;
  watchSession(initial);
  return true;
}
