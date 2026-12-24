/** 把浏览器的 User-Agent 解析成“Windows · Chrome”这样易读的文字；认不出的部分省略。 */
export function deviceLabel(userAgent: string | null | undefined): string {
  const ua = userAgent ?? "";
  if (!ua.trim()) return "未知设备";
  // 顺序有讲究：很多浏览器的 UA 里同时带着 Chrome / Safari / Mozilla
  let os: string | undefined;
  if (/Windows/i.test(ua)) os = "Windows";
  else if (/Android/i.test(ua)) os = "Android";
  else if (/iPhone|iPod/i.test(ua)) os = "iPhone";
  else if (/iPad/i.test(ua)) os = "iPad";
  else if (/Mac OS X|Macintosh/i.test(ua)) os = "macOS";
  else if (/CrOS/i.test(ua)) os = "ChromeOS";
  else if (/Linux|X11/i.test(ua)) os = "Linux";

  let browser: string | undefined;
  if (/MicroMessenger/i.test(ua)) browser = "微信";
  else if (/Edg(e|A|iOS)?\//i.test(ua)) browser = "Edge";
  else if (/OPR\/|Opera/i.test(ua)) browser = "Opera";
  else if (/Firefox\/|FxiOS\//i.test(ua)) browser = "Firefox";
  else if (/Chrome\/|CriOS\//i.test(ua)) browser = "Chrome";
  else if (/Safari\//i.test(ua)) browser = "Safari";

  const parts = [os, browser].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join(" · ") : "未知设备";
}

/** 登录时间：服务器给的是毫秒时间戳（万一是秒也能认）。 */
export function formatLoginTime(time: number): string {
  const date = new Date(time < 1e12 ? time * 1000 : time);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
