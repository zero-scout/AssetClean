export type SkeletonVariant = "cards" | "list" | "paragraph" | "sidebar" | "chart" | "media" | "workbench";

function CardGrid({ items }: { items: number[] }) {
  return <div className="ui-skeleton-grid" aria-hidden="true">
    {items.map((i) => (
      <div className="ui-skeleton-card" key={i}>
        <i className="ui-bone" />
        <div className="ui-skeleton-meta"><b className="ui-bone" /><span className="ui-bone" /></div>
      </div>
    ))}
  </div>;
}

export function Skeleton({ variant = "paragraph", count = 4, className = "" }: {
  variant?: SkeletonVariant;
  count?: number;
  className?: string;
}) {
  const items = Array.from({ length: count }, (_, index) => index);
  if (variant === "workbench") {
    return (
      <div className={`ui-skeleton-workbench ${className}`} role="status" aria-label="正在加载工作区">
        <div aria-hidden="true">{items.map((i) => <i className="ui-bone" key={i} />)}</div>
        <section aria-hidden="true">
          <header><i className="ui-bone" /><b className="ui-bone" /><i className="ui-bone" /></header>
          <CardGrid items={items} />
        </section>
      </div>
    );
  }
  return (
    <div className={`ui-skeleton ${className}`} role="status" aria-label="正在加载">
      {variant === "cards" ? <CardGrid items={items} /> : variant === "chart" || variant === "media" ? (
        <div aria-hidden="true" className={`ui-skeleton-${variant} ui-bone`} />
      ) : (
        <div aria-hidden="true" className={`ui-skeleton-${variant}`}>
          {variant === "list" ? items.map((i) => (
            <div className="ui-skeleton-row" key={i}><i className="ui-bone" /><span className="ui-bone" /><b className="ui-bone" /></div>
          )) : items.map((i) => <i className="ui-bone" key={i} />)}
        </div>
      )}
    </div>
  );
}
