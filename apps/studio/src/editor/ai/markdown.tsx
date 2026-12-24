import { useState, type ReactNode } from "react";
import { copyText } from "../../shell/clipboard";
import { Icon } from "../../ui/Icon";

/* ==========================================================================
   对话回复的渲染器：只认一小部分 Markdown，全部渲染成 React 元素（文字由 React 转义），
   没有 dangerouslySetInnerHTML，也没有第三方库。
   支持：段落、有序 / 无序列表、粗体、行内代码、代码块（等宽、可复制）；
   标题当作粗体段落；链接只显示文字，不可点击；其余符号按普通文字显示；换行保持。
   ========================================================================== */

type Block =
  | { type: "p"; text: string }
  | { type: "ul" | "ol"; items: string[] }
  | { type: "code"; text: string };

export function parseBlocks(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let para: string[] = [];
  let list: { type: "ul" | "ol"; items: string[] } | null = null;
  const flushPara = () => {
    if (para.length > 0) blocks.push({ type: "p", text: para.join("\n") });
    para = [];
  };
  const flushList = () => {
    if (list) blocks.push(list);
    list = null;
  };
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (/^\s*```/.test(line)) {
      flushPara();
      flushList();
      const code: string[] = [];
      index += 1;
      while (index < lines.length && !/^\s*```\s*$/.test(lines[index]!)) {
        code.push(lines[index]!);
        index += 1;
      }
      blocks.push({ type: "code", text: code.join("\n") });
      continue;
    }
    if (!line.trim()) {
      flushPara();
      flushList();
      continue;
    }
    const bullet = /^\s*[-*+•]\s+(.*)$/.exec(line);
    const numbered = bullet ? null : /^\s*\d+[.)、]\s+(.*)$/.exec(line);
    const item = bullet ?? numbered;
    if (item) {
      flushPara();
      const type = bullet ? "ul" : "ol";
      if (!list || list.type !== type) {
        flushList();
        list = { type, items: [] };
      }
      list.items.push(item[1] ?? "");
      continue;
    }
    // 列表项下面缩进的续行并进上一项
    if (list && /^\s{2,}\S/.test(line)) {
      list.items[list.items.length - 1] += `\n${line.trim()}`;
      continue;
    }
    flushList();
    const heading = /^\s{0,3}#{1,6}\s+(.*)$/.exec(line);
    if (heading) {
      flushPara();
      blocks.push({ type: "p", text: `**${(heading[1] ?? "").replace(/\*\*/g, "")}**` });
      continue;
    }
    para.push(line);
  }
  flushPara();
  flushList();
  return blocks;
}

const INLINE = /\*\*([^*\n]+?)\*\*|`([^`\n]+)`|\[([^\]\n]+)\]\([^)\n]*\)/g;

/** 行内：粗体、行内代码；链接只留文字。 */
function renderInline(text: string, depth = 0): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let key = 0;
  for (const match of text.matchAll(INLINE)) {
    const at = match.index ?? 0;
    if (at > last) out.push(text.slice(last, at));
    if (match[1] !== undefined) out.push(<strong key={key++}>{depth < 1 ? renderInline(match[1], depth + 1) : match[1]}</strong>);
    else if (match[2] !== undefined) out.push(<code key={key++}>{match[2]}</code>);
    else if (match[3] !== undefined) out.push(match[3]);
    last = at + match[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function CodeBlock({ text }: { text: string }) {
  const [state, setState] = useState<"idle" | "done" | "fail">("idle");
  const copy = async () => {
    const ok = await copyText(text);
    setState(ok ? "done" : "fail");
    window.setTimeout(() => setState("idle"), 1600);
  };
  return (
    <div className="aig-code">
      <button className="aig-code-copy" onClick={() => void copy()} aria-label="复制代码">
        <Icon name={state === "done" ? "check" : "copy"} size={12} />{state === "done" ? "已复制" : state === "fail" ? "复制失败" : "复制"}
      </button>
      <pre><code>{text}</code></pre>
    </div>
  );
}

export function ChatMarkdown({ text }: { text: string }) {
  const blocks = parseBlocks(text);
  return (
    <div className="aig-md">
      {blocks.map((block, index) => {
        if (block.type === "code") return <CodeBlock key={index} text={block.text} />;
        if (block.type === "p") return <p key={index}>{renderInline(block.text)}</p>;
        const Tag = block.type;
        return <Tag key={index}>{block.items.map((item, at) => <li key={at}>{renderInline(item)}</li>)}</Tag>;
      })}
    </div>
  );
}
