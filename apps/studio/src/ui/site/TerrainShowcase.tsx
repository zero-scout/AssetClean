import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Icon } from "../Icon";
import "./terrain-showcase.css";

const QuickDraw = lazy(() => import("../../terrain/QuickDraw"));

/** Keep the homepage's initial bundle free of the map painter and all exporters. */
export function TerrainShowcase() {
  const section = useRef<HTMLElement>(null);
  const transfer = useRef<(() => void) | null>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (!section.current || !("IntersectionObserver" in window)) {
      setNear(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setNear(true);
          observer.disconnect();
        }
      },
      { rootMargin: "320px 0px" },
    );
    observer.observe(section.current);
    return () => observer.disconnect();
  }, []);
  const still = (
    <div className="tr-still">
      <img src="/terrain/valley.png" width={480} height={288} loading="lazy" alt="溪谷营地的草地、石桥和河道" />
    </div>
  );
  return (
    <section className="home-band tone-soft tr-showcase" ref={section} aria-label="像素地形工坊试画">
      <div className="home-band-inner tr-intro">
        <div className="tr-intro-copy">
          <span>
            <Icon name="terrain" size={18} />
            像素地形工坊
          </span>
          <h2>
            画一条河，
            <br />
            岸线自动接好。
          </h2>
          <p>在地图上拖出一条支流，换成沙路把小屋连到桥边。切换两种拼法，看看拐角有什么变化。</p>
          <a
            className="btn btn-primary btn-lg"
            href="/studio/terrain"
            onClick={(e) => {
              if (!e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.button) transfer.current?.();
            }}
          >
            进入地形工坊
            <Icon name="arrowRight" size={16} />
          </a>
        </div>
        <div className="tr-demo">
          {near ? (
            <Suspense fallback={still}>
              <QuickDraw transfer={transfer} />
            </Suspense>
          ) : (
            still
          )}
        </div>
      </div>
    </section>
  );
}
