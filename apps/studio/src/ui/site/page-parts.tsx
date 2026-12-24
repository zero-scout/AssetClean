import { Icon, type IconName } from "../Icon";
import type { Notice } from "../chrome";
import type { Go } from "./layout";

export type PageProps = { go: Go; sub?: string; busy: boolean; notice?: Notice; onEnter: () => void; onImport: () => void };

export function Faq({ items }: { items: Array<[string, string]> }) {
  return (
    <div className="faq">
      {items.map(([question, answer], index) => (
        <details key={question} open={index === 0}>
          <summary>{question}<Icon name="plus" size={16} /></summary>
          <p>{answer}</p>
        </details>
      ))}
    </div>
  );
}

export function CardGrid({ items, columns = 3 }: { items: Array<{ icon: IconName; title: string; body: string; tag?: string }>; columns?: number }) {
  const safeCols = Math.min(3, Math.max(1, columns));
  return (
    <div className="card-grid" data-columns={safeCols}>
      {items.map((item) => (
        <div key={item.title} className="mini-card">
          <span className="mini-icon"><Icon name={item.icon} size={17} /></span>
          {item.tag && <em className="mini-tag">{item.tag}</em>}
          <strong>{item.title}</strong>
          <span>{item.body}</span>
        </div>
      ))}
    </div>
  );
}
