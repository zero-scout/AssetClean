/** 账户及项目通知邮件。品牌名来自配置。 */
export type MailContent = { subject: string; text: string; html: string; links: string[] };

const escapeHtml = (value: string): string =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");

type CodeBox = { code: string; hint: string };

function codeBox({ code, hint }: CodeBox): string {
  return `<div style="margin:18px 0;padding:14px;text-align:center;background:#f5f5f7;border:1px solid #d2d2d7;border-radius:10px;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:28px;font-weight:700;letter-spacing:6px;color:#1d1d1f">${escapeHtml(code)}</div>` +
    `<p style="margin:0 0 14px;color:#6e6e73">${escapeHtml(hint)}</p>`;
}

/** 简洁的单栏 HTML：只用行内样式，不引用外部资源。 */
function page(brand: string, title: string, paragraphs: string[], action?: { label: string; link: string }, box?: CodeBox): string {
  const body = paragraphs.map((line) => `<p style="margin:0 0 14px">${escapeHtml(line)}</p>`).join("");
  const button = action
    ? `<p style="margin:22px 0"><a href="${escapeHtml(action.link)}" style="display:inline-block;padding:10px 20px;background:#0071e3;color:#ffffff;text-decoration:none;border-radius:10px">${escapeHtml(action.label)}</a></p>` +
      `<p style="margin:0 0 14px;color:#6e6e73;font-size:13px">按钮打不开时，请复制下面的地址到浏览器：<br><span style="word-break:break-all">${escapeHtml(action.link)}</span></p>`
    : "";
  return (
    `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head>` +
    `<body style="margin:0;padding:24px;background:#f5f5f7;font-family:-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;color:#1d1d1f;line-height:1.7">` +
    `<div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e5e5ea;border-radius:14px;padding:28px">` +
    `<p style="margin:0 0 18px;color:#0071e3;font-size:17px;font-weight:600">${escapeHtml(brand)}</p>${body}${box ? codeBox(box) : ""}${button}` +
    `<p style="margin:18px 0 0;color:#6e6e73;font-size:12px">这是系统自动发送的邮件，请勿直接回复。</p></div></body></html>`
  );
}

function compose(brand: string, subject: string, paragraphs: string[], action?: { label: string; link: string }, box?: CodeBox): MailContent {
  const text = [...paragraphs, ...(box ? [box.code, box.hint] : []), ...(action ? [`${action.label}：`, action.link] : []), "", `—— ${brand}`].join("\n\n").replace(/\n\n(?=http)/, "\n");
  return { subject, text, html: page(brand, subject, paragraphs, action, box), links: action ? [action.link] : [] };
}

export function registerCodeMail(brand: string, code: string, minutes: number): MailContent {
  return compose(brand, `你的 ${brand} 注册验证码：${code}`, ["请在注册页面输入以下验证码。", "如果不是你本人操作，请忽略这封邮件。"], undefined, { code, hint: `${minutes} 分钟内有效` });
}

export function verifyEmailMail(brand: string, link: string, hours: number, code?: string, codeMinutes = 10): MailContent {
  return compose(
    brand,
    `验证你的 ${brand} 邮箱`,
    ["你好，", `请点击下面的链接验证这个邮箱。链接 ${hours} 小时内有效，且只能使用一次。`, "如果不是你本人注册，请忽略这封邮件，不会有任何改动。"],
    { label: "验证邮箱", link },
    code ? { code, hint: `${codeMinutes} 分钟内有效，如邮箱客户端无法直接打开链接，可回页面输入此验证码` } : undefined,
  );
}

export function resetPasswordMail(brand: string, link: string, minutes: number, code?: string, codeMinutes = 10): MailContent {
  return compose(
    brand,
    `重置你的 ${brand} 密码`,
    ["你好，", `我们收到了重置密码的请求。请点击下面的链接设置新密码。链接 ${minutes} 分钟内有效，且只能使用一次。`, "如果不是你本人操作，请忽略这封邮件，你的密码不会改变。"],
    { label: "重置密码", link },
    code ? { code, hint: `${codeMinutes} 分钟内有效，可直接在「找回密码」窗口输入验证码设置新密码` } : undefined,
  );
}

export function passwordChangedMail(brand: string, when: Date): MailContent {
  const time = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Shanghai" }).format(when);
  return compose(brand, `你的 ${brand} 密码已修改`, ["你好，", `你的账号密码已在 ${time}（北京时间）修改，其他设备上的登录已全部退出。`, "如果不是你本人操作，请尽快使用“忘记密码”重新设置密码，并联系我们。"]);
}

export function accessRequestMail(brand: string, info: { projectName: string; requesterName: string; requesterEmail: string; role: "viewer" | "editor"; link?: string | null }): MailContent {
  const clean = (value: string) => value.replace(/[\r\n\u0000]/g, " ").trim();
  const project = clean(info.projectName) || "云端项目";
  const requester = clean(info.requesterName) || info.requesterEmail;
  const roleLabel = info.role === "editor" ? "可编辑" : "仅查看";
  return compose(
    brand,
    `新的项目访问申请：${project} · ${brand}`,
    ["你好，", `${requester}（${info.requesterEmail}）申请以“${roleLabel}”权限访问你的云端项目「${project}」。`, "请打开工作台的“访问申请”页面同意或拒绝。"],
    info.link ? { label: "查看访问申请", link: info.link } : undefined,
  );
}
