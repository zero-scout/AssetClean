import type { UiNode } from "../model";

/**
 * 针对当前项目的工具：按规则批量改图层名、多语言文本表导出 / 导回。
 * 只改节点的名字和文字，节点 id 不变（Cocos 里再次导入照样对得上）。
 */

/* ---------- 批量改名 ---------- */

export const RENAME_RULES = [
  { id: "semantic", label: "标成按钮的 → btn_" },
  { id: "button", label: "名字含“按钮”/ button → btn_" },
  { id: "panel", label: "名字含“框”/ panel → sp_" },
  { id: "ref", label: "名字含“参考”“效果图” → ref_" },
] as const;

export type RenameChange = { id: string; from: string; to: string; rule: string };

function walk(root: UiNode, visit: (node: UiNode) => void) {
  for (const child of root.children) {
    visit(child);
    walk(child, visit);
  }
}

export function previewRename(root: UiNode, ruleIds: string[], onlyIds?: Set<string>): RenameChange[] {
  const changes: RenameChange[] = [];
  walk(root, (node) => {
    if (onlyIds && !onlyIds.has(node.id)) return;
    const name = node.name;
    const lower = name.toLowerCase();
    const has = (prefix: string) => lower.startsWith(prefix);
    let to: string | undefined;
    let rule = "";
    if (ruleIds.includes("ref") && !has("ref_") && /参考|效果图|\bref\b/i.test(name)) { to = `ref_${name}`; rule = "ref"; }
    else if (ruleIds.includes("semantic") && node.kind === "button" && !has("btn_")) { to = `btn_${name}`; rule = "semantic"; }
    else if (ruleIds.includes("button") && !has("btn_") && /按钮|button/i.test(name)) { to = `btn_${name}`; rule = "button"; }
    else if (ruleIds.includes("panel") && !has("sp_") && node.kind === "image" && /框|panel/i.test(name)) { to = `sp_${name}`; rule = "panel"; }
    if (to) changes.push({ id: node.id, from: name, to, rule });
  });
  return changes;
}

export function applyNames(root: UiNode, names: Map<string, string>): UiNode {
  const visit = (node: UiNode): UiNode => {
    const children = node.children.map(visit);
    const name = names.get(node.id);
    const childrenChanged = children.some((child, index) => child !== node.children[index]);
    if (name === undefined && !childrenChanged) return node;
    return { ...node, ...(name !== undefined ? { name } : {}), children };
  };
  return visit(root);
}

/* ---------- 多语言文本表 ---------- */

export const LANGS: Array<[string, string]> = [["简体中文", "zh-CN"], ["繁體中文", "zh-TW"], ["English", "en"], ["日本語", "ja"], ["한국어", "ko"], ["Español", "es"]];

export type TextRow = { id: string; key: string; text: string };

export function collectTexts(root: UiNode): TextRow[] {
  const rows: TextRow[] = [];
  const used = new Map<string, number>();
  walk(root, (node) => {
    if (!node.text || (node.kind !== "text" && node.kind !== "button")) return;
    const count = used.get(node.name) ?? 0;
    used.set(node.name, count + 1);
    rows.push({ id: node.id, key: count ? `${node.name}_${count + 1}` : node.name, text: node.text });
  });
  return rows;
}

/**
 * 防 Excel 公式注入与数值求值篡改（如游戏常见 "+100"、"-20%"、"=..."，见 AUDIT-P2-12）。
 * 对匹配 /^'*[=+\-@\t\r]/ 的文本前置一个单引号；导回时对 /^'+[=+\-@\t\r]/ 去掉最前一个单引号，保证任意文本双射无损往返。
 */
export function escapeCsvFormula(value: string): string {
  return /^'*[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

export function unescapeCsvFormula(value: string): string {
  return /^'+[=+\-@\t\r]/.test(value) ? value.slice(1) : value;
}

const csvCell = (value: string) => {
  const safe = escapeCsvFormula(value);
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** 项目里已有的译文（AI 翻译写进 project.i18n.langs）：语言名 → 节点 id → 译文。 */
export type Translations = Record<string, Record<string, string>> | undefined;

/** 第一列 key、第二列节点 id，后面每列一种语言；当前文字放在第一种语言里，其余语言有译文就填上。 */
export function textsToCsv(rows: TextRow[], langs: string[], excel: boolean, translations?: Translations): string {
  const header = ["key", "id", ...langs];
  const lines = [header, ...rows.map((row) => [row.key, row.id, row.text, ...langs.slice(1).map((lang) => translations?.[lang]?.[row.id] ?? "")])].map((cells) => cells.map(csvCell).join(","));
  return `${excel ? "﻿" : ""}${lines.join("\r\n")}\r\n`;
}

export function textsToJson(rows: TextRow[], langs: string[], translations?: Translations): string {
  const codes = langs.map((lang) => LANGS.find(([label]) => label === lang)?.[1] ?? lang);
  const table: Record<string, Record<string, string>> = {};
  codes.forEach((code, index) => {
    table[code] = Object.fromEntries(rows.map((row) => [row.key, index === 0 ? row.text : translations?.[langs[index]!]?.[row.id] ?? ""]));
  });
  return `${JSON.stringify({ ids: Object.fromEntries(rows.map((row) => [row.key, row.id])), texts: table }, null, 2)}\n`;
}

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const source = text.replace(/^﻿/, "");
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i]!;
    if (quoted) {
      if (char === '"' && source[i + 1] === '"') { cell += '"'; i += 1; }
      else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") { row.push(cell); cell = ""; }
    else if (char === "\n" || char === "\r") {
      if (char === "\r" && source[i + 1] === "\n") i += 1;
      row.push(cell);
      if (row.some((value) => value !== "")) rows.push(row);
      row = [];
      cell = "";
    } else cell += char;
  }
  row.push(cell);
  if (row.some((value) => value !== "")) rows.push(row);
  return rows;
}

/** 读回文本表：返回能选的语言列，以及每种语言 节点 id → 文字。 */
export function readTextTable(fileName: string, content: string, rows: TextRow[]): Map<string, Map<string, string>> {
  const byKey = new Map(rows.map((row) => [row.key, row.id]));
  const result = new Map<string, Map<string, string>>();
  if (/\.json$/i.test(fileName)) {
    const parsed = JSON.parse(content) as { ids?: Record<string, string>; texts?: Record<string, Record<string, string>> };
    for (const [lang, texts] of Object.entries(parsed.texts ?? {})) {
      const map = new Map<string, string>();
      for (const [key, text] of Object.entries(texts)) {
        const id = parsed.ids?.[key] ?? byKey.get(key);
        if (id && text) map.set(id, text);
      }
      result.set(lang, map);
    }
    return result;
  }
  const table = parseCsv(content);
  const header = table[0] ?? [];
  const idColumn = header.indexOf("id");
  const keyColumn = header.indexOf("key");
  header.forEach((lang, column) => {
    if (column === idColumn || column === keyColumn) return;
    const map = new Map<string, string>();
    for (const line of table.slice(1)) {
      const id = unescapeCsvFormula((idColumn >= 0 ? line[idColumn] : undefined) || "") || byKey.get(unescapeCsvFormula(line[keyColumn] ?? ""));
      const rawText = line[column];
      const text = rawText !== undefined ? unescapeCsvFormula(rawText) : undefined;
      if (id && text) map.set(id, text);
    }
    result.set(lang, map);
  });
  return result;
}

export function applyTexts(root: UiNode, texts: Map<string, string>): UiNode {
  const visit = (node: UiNode): UiNode => {
    const children = node.children.map(visit);
    const text = texts.get(node.id);
    const childrenChanged = children.some((child, index) => child !== node.children[index]);
    if (text === undefined && !childrenChanged) return node;
    return { ...node, ...(text !== undefined ? { text } : {}), children };
  };
  return visit(root);
}
