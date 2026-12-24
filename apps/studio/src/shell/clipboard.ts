/** 复制文字到剪贴板；没有剪贴板权限（非 HTTPS 等）时退回到临时 textarea + execCommand("copy")。 */
export async function copyText(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // 非 HTTPS、失焦或浏览器拒绝权限时自动降级到 execCommand
    }
  }
  if (typeof document === "undefined" || !document.body) return false;
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.left = "-9999px";
  area.style.top = "0";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.focus?.();
  area.select();
  area.setSelectionRange?.(0, text.length);
  let ok = false;
  try {
    ok = typeof document.execCommand === "function" ? document.execCommand("copy") : false;
  } catch {
    ok = false;
  }
  if (typeof area.remove === "function") area.remove();
  else area.parentNode?.removeChild(area);
  return ok;
}
