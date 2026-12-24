const STORAGE_PREFIX = "cus-agent-bridge:";

export function bridgeScope(project: string, userId?: number) {
  return `${userId ?? "guest"}:${project}`;
}

export function readStoredTokens(projectKey: string): { browserToken?: string; agentToken?: string } | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(`${STORAGE_PREFIX}${projectKey}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    if (!("browserToken" in parsed) || typeof parsed.browserToken !== "string" ||
        !("agentToken" in parsed) || typeof parsed.agentToken !== "string") return null;
    return { browserToken: parsed.browserToken, agentToken: parsed.agentToken };
  } catch {
    return null;
  }
}

export function writeStoredTokens(projectKey: string, browserToken: string, agentToken: string): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(`${STORAGE_PREFIX}${projectKey}`, JSON.stringify({ browserToken, agentToken }));
  } catch {
    // ignore storage errors
  }
}

export function clearStoredTokens(projectKey: string): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(`${STORAGE_PREFIX}${projectKey}`);
  } catch {
    // ignore
  }
}
