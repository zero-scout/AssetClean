import { useCallback, useEffect, useState, type RefObject } from "react";

const EMPTY_REF: RefObject<HTMLElement | null> = { current: null };

/**
 * SSR 安全的 prefers-reduced-motion 检测：服务端默认返回 false，
 * 挂载后跟随系统减动设置实时切换。
 */
export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReduced(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  return reduced;
}

/**
 * 可见视口检测：仅当展示区接近或处于视口内时推进定时器，避免后台空耗。
 */
export function useInViewport(ref: RefObject<HTMLElement | null>, rootMargin = "140px"): boolean {
  const [visible, setVisible] = useState(true);

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver !== "function") return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry) setVisible(entry.isIntersecting);
      },
      { rootMargin, threshold: 0.05 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, rootMargin]);

  return visible;
}

/**
 * 视口内自动节拍状态机：支持悬停/点击暂停、减动模式冻结与手动跳转任意节拍。
 */
export function useAutoSteps(
  durationsMs: readonly number[],
  options?: {
    paused?: boolean;
    containerRef?: RefObject<HTMLElement | null>;
    initialStep?: number;
  },
): {
  step: number;
  setStep: (next: number) => void;
} {
  const count = durationsMs.length;
  const [step, setStepState] = useState(() => {
    const init = options?.initialStep ?? 0;
    return count > 0 ? ((init % count) + count) % count : 0;
  });
  const inView = useInViewport(options?.containerRef ?? EMPTY_REF);
  const reduced = usePrefersReducedMotion();
  const paused = reduced || Boolean(options?.paused) || (Boolean(options?.containerRef) && !inView);

  useEffect(() => {
    if (paused || count <= 1) return;
    const ms = durationsMs[step] ?? 2400;
    const timer = window.setTimeout(() => {
      setStepState((prev) => (prev + 1) % count);
    }, ms);
    return () => window.clearTimeout(timer);
  }, [paused, step, count, durationsMs]);

  const setStep = useCallback((next: number) => {
    if (count <= 0) return;
    setStepState(((next % count) + count) % count);
  }, [count]);

  return { step, setStep };
}
