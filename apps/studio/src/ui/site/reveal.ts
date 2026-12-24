import { useEffect, type RefObject } from "react";

/**
 * 官网滚动出场：卡片和每段内容第一次进屏时从下方淡入上浮，同一批进屏的依次错开。
 * 动画放完就把临时的类去掉，卡片原来的悬停效果不受影响。系统开了“减少动态效果”时不做。
 */

// 整段内容
const BLOCKS = [".feat-copy", ".feat-demo", ".intro", ".stack-copy", ".cta", ".page-demo", ".faq", ".mkt-plan-table"];
// 卡片
const CARDS = [
  ".pipe-step", ".mini-card", ".step", ".plugin-item", ".tool-card", ".release-card",
  ".course-grid > *", ".handbook-card", ".home-learn-card", ".engine-card", ".contact-channel",
];
const SELECTOR = [...BLOCKS, ...CARDS].join(",");
const STAGGER_MS = 70;
const MAX_STAGGER = 6;

export function useReveal(rootRef: RefObject<HTMLElement | null>, key: string) {
  useEffect(() => {
    const root = rootRef.current;
    if (!root || typeof IntersectionObserver === "undefined") return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;

    const finish = (element: HTMLElement) => {
      element.classList.remove("reveal", "is-in");
      element.style.removeProperty("--reveal-delay");
    };

    const timers = new Set<number>();
    const revealNow = (element: HTMLElement, delayMs: number) => {
      observer.unobserve(element);
      element.style.setProperty("--reveal-delay", `${delayMs}ms`);
      element.classList.add("is-in");
      const done = (event: AnimationEvent) => {
        if (event.target !== element) return;
        element.removeEventListener("animationend", done);
        finish(element);
      };
      element.addEventListener("animationend", done);
      // 兜底定时器：确保极速滚动或主题切换打断动画时绝不残留 opacity: 0 隐身卡
      const fallback = window.setTimeout(() => {
        element.removeEventListener("animationend", done);
        finish(element);
        timers.delete(fallback);
      }, delayMs + 650);
      timers.add(fallback);
    };

    const observer = new IntersectionObserver(
      (entries) => {
        // 同一批进屏的按从上到下、从左到右排，依次错开
        const shown = entries
          .filter((entry) => entry.isIntersecting)
          .map((entry) => entry.target as HTMLElement)
          .sort((a, b) => {
            const ra = a.getBoundingClientRect();
            const rb = b.getBoundingClientRect();
            return Math.abs(ra.top - rb.top) > 8 ? ra.top - rb.top : ra.left - rb.left;
          });
        shown.forEach((element, index) => {
          revealNow(element, Math.min(index, MAX_STAGGER) * STAGGER_MS);
        });
      },
      { threshold: 0.01, rootMargin: "0px 0px 40px 0px" },
    );

    const sweepVisible = () => {
      root.querySelectorAll<HTMLElement>(".reveal:not(.is-in)").forEach((element) => {
        const rect = element.getBoundingClientRect();
        if (rect.top < window.innerHeight + 24) {
          revealNow(element, 0);
        }
      });
    };

    const scan = () => {
      root.querySelectorAll<HTMLElement>(SELECTOR).forEach((element) => {
        if (element.dataset.reveal) return;
        element.dataset.reveal = "1";
        // 首屏可见区域内或已经在屏幕上方的元素直接呈现，避免首屏闪烁
        const rect = element.getBoundingClientRect();
        if (rect.bottom < 0 || rect.top < window.innerHeight * 0.96) return;
        element.classList.add("reveal");
        observer.observe(element);
      });
      sweepVisible();
    };

    // 标签切换会换一批内容：等这一帧的改动结束再扫一遍
    let pending = 0;
    const mutation = new MutationObserver(() => {
      if (pending) return;
      pending = requestAnimationFrame(() => {
        pending = 0;
        scan();
      });
    });

    scan();
    window.addEventListener("scroll", sweepVisible, { passive: true });
    mutation.observe(root, { childList: true, subtree: true });
    return () => {
      cancelAnimationFrame(pending);
      window.removeEventListener("scroll", sweepVisible);
      timers.forEach((id) => window.clearTimeout(id));
      timers.clear();
      mutation.disconnect();
      observer.disconnect();
      // 开发模式下 effect 会跑两次：清掉标记，下一次重新接管
      root.querySelectorAll<HTMLElement>("[data-reveal]").forEach((element) => {
        finish(element);
        delete element.dataset.reveal;
      });
    };
  }, [rootRef, key]);
}
