import type { Skin } from "./voyageArt";

export type SampleSheets = Awaited<ReturnType<typeof loadVoyageSheets>>;

export async function loadVoyageSheets(skin: Skin, lobby: boolean, signal?: AbortSignal) {
  const sheet = (name: string) => loadSheet(name, signal, lobby || !signal ? 45000 : 12000);
  const [scene, atlas, cats, ports, deck, slash] = await Promise.all([
    sheet(lobby ? "horizon-" + skin : skin), sheet("items-" + skin),
    lobby ? sheet("captains") : null, lobby ? sheet("ports") : null, lobby ? sheet("deck") : null,
    lobby && signal ? sheet("slash.png") : undefined,
  ]);
  return { scene, atlas, cats, ports, deck, slash, signal };
}

/** Load the same source pixels as the template renderer. Retry one interrupted transfer. */
export async function loadSheet(name: string, signal?: AbortSignal, timeout = 45000): Promise<HTMLImageElement> {
  const path = name === "slash.png" ? name : `voyage/${name}.webp`;
  const url = `${import.meta.env.BASE_URL}starport/${path}`;
  for (let attempt = 0; ; ++attempt) {
    signal?.throwIfAborted();
    const request = new AbortController();
    const cancel = () => request.abort();
    signal?.addEventListener("abort", cancel, { once: true });
    const timer = window.setTimeout(cancel, timeout);
    let retryable = true;
    try {
      const response = await fetch(url, { signal: request.signal });
      if (!response.ok) {
        retryable = response.status >= 500 || response.status === 408;
        throw new Error("星港素材暂时无法读取");
      }
      const src = URL.createObjectURL(await response.blob());
      try {
        const image = new Image();
        image.src = src;
        await image.decode();
        signal?.throwIfAborted();
        return image;
      } finally {
        URL.revokeObjectURL(src);
      }
    } catch (error) {
      if (signal?.aborted || !retryable || attempt > 0) throw error;
    } finally {
      window.clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
    }
  }
}
