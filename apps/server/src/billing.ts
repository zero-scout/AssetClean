import type { Config } from "./config.ts";
import type { Deps, Route } from "./types.ts";
import { sendJson } from "./http.ts";
import { FREE_MAX_VERSIONS } from "./plans.ts";

export function createBilling(config: Config) {
  const entitlements = { maxVersions: FREE_MAX_VERSIONS, maxProjects: 200, storageBytes: config.userQuotaBytes };
  return { effective: (_userId: number) => ({ plan: "free" as const, periodEnd: null, entitlements }) };
}
export type Billing = ReturnType<typeof createBilling>;

export function billingRoutes(deps: Deps): Route[] {
  const { db, billing, ai } = deps;
  return [
    { method: "GET", pattern: /^\/api\/plans$/, handler({ res }) {
      const { plan, entitlements } = billing.effective(0);
      sendJson(res, 200, {
        betaMode: true, features: ai.features,
        plans: [{ id: plan, name: "社区版", entitlements, price: { month: null, quarter: null, year: null, currency: "CNY" } }],
        purchase: { redeem: false, online: false, provider: null },
      });
    } },
    { method: "GET", pattern: /^\/api\/billing$/, handler({ req, res }) {
      const { id } = deps.requireUser(req);
      const usage = db.prepare("SELECT (SELECT count(*) FROM projects WHERE user_id=?) projects, (SELECT coalesce(sum(size),0) FROM blobs WHERE user_id=?) storageBytes").get(id,id);
      sendJson(res, 200, { ...billing.effective(id), usage, trialEligible: false, history: [], orders: [] });
    } },
  ];
}
