export type PublicBoot = Readonly<{
  version: 1 | null;
  release: "unknown" | "beta" | "public";
  channel?: "public-beta" | "community";
  mailEnabled: boolean;
  turnstileEnabled: boolean;
}>;

/** 旧版 HTML、离线壳或无效配置都不能启用商业入口。 */
export function readBoot(doc?: Document): PublicBoot {
  const meta = (name: string) => doc?.head?.querySelector?.<HTMLMetaElement>(`meta[name="ac-${name}"]`)?.content;
  const release = doc?.documentElement?.dataset?.release;
  const mail = meta("mail-enabled");
  const challenge = meta("turnstile-enabled");
  if (meta("boot-version") !== "1" || (release !== "beta" && release !== "public") || release !== meta("release")
    || (mail !== "0" && mail !== "1") || (challenge !== "0" && challenge !== "1")) {
    return { version: null, release: "unknown", mailEnabled: false, turnstileEnabled: false };
  }
  const channel = meta("channel");
  return { version: 1, release, ...(channel === "public-beta" || channel === "community" ? { channel } : {}), mailEnabled: mail === "1", turnstileEnabled: challenge === "1" };
}

export const boot = readBoot(typeof document === "undefined" ? undefined : document);
export const openStudio = boot.channel === "public-beta" || boot.channel === "community";
export const editionLabel = boot.channel === "community" ? "社区版" : openStudio ? "公测版" : "内测版";
