import { HttpError } from "./http.ts";

export const CONTACT_TOPICS = ["product", "business", "bug", "billing", "team"] as const;
export const WAITLIST_TOPICS = ["plan-indie", "plan-pro", "plan-team", "engine-cocos2x", "engine-unity", "engine-godot", "engine-unreal"] as const;

export type ContactTopic = (typeof CONTACT_TOPICS)[number];
export type WaitlistTopic = (typeof WAITLIST_TOPICS)[number];

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
/** 昵称里连制表符、换行都不要：它可能出现在邮件和界面的各个位置（CR / LF 绝不能进邮件头）。 */
// eslint-disable-next-line no-control-regex
const STRICT_CONTROL = /[\u0000-\u001f\u007f\u2028\u2029]/;
/** 邮箱里不该出现的符号：写进信封和邮件头之前先在入口挡掉 */
const EMAIL_FORBIDDEN = /[<>(),;:"\\[\]]/;

function bad(message: string): never {
  throw new HttpError(400, message);
}

function text(value: unknown, label: string): string {
  if (typeof value !== "string") bad(`请填写${label}`);
  return value.trim();
}

export function parseEmail(value: unknown): string {
  const email = text(value, "邮箱").toLowerCase();
  if (email.length < 3 || email.length > 254 || CONTROL.test(email) || EMAIL_FORBIDDEN.test(email) || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) bad("请输入有效的邮箱地址");
  return email;
}

export function parsePassword(value: unknown): string {
  if (typeof value !== "string") bad("请输入密码");
  if (value.length < 8) bad("密码至少 8 位");
  if (value.length > 128) bad("密码最长 128 位");
  return value;
}

export function parseDisplayName(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  const name = text(value, "昵称");
  if (name.length > 40 || STRICT_CONTROL.test(name)) bad("昵称最长 40 个字符，且不能含换行等控制字符");
  return name || null;
}

export type ContactInput = { topic: ContactTopic; name: string | null; contact: string | null; message: string };

export function parseContact(body: Record<string, unknown>): ContactInput {
  const topic = body.topic;
  if (typeof topic !== "string" || !(CONTACT_TOPICS as readonly string[]).includes(topic)) bad("请选择咨询类型");
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (name.length > 80 || CONTROL.test(name)) bad("称呼最长 80 个字符");
  const contact = typeof body.contact === "string" ? body.contact.trim() : "";
  if (contact.length > 200 || CONTROL.test(contact)) bad("联系方式最长 200 个字符");
  const message = text(body.message, "留言内容");
  if (message.length < 5) bad("留言内容至少 5 个字");
  if (message.length > 5000) bad("留言内容最长 5000 个字");
  return { topic: topic as ContactTopic, name: name || null, contact: contact || null, message };
}

export function parseWaitlistTopic(value: unknown): WaitlistTopic {
  if (typeof value !== "string" || !(WAITLIST_TOPICS as readonly string[]).includes(value)) bad("不认识的通知类型");
  return value as WaitlistTopic;
}
