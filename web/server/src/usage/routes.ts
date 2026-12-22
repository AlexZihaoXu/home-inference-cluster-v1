// The usage part of the API (INF-9): everyone's own, and for admins everyone's, the models' cards and the server's
// settings. Only numbers: a chat can't be reached from here.

import type { Accounts, UserRow } from "../accounts/store.ts";
import { admin, type Call, HttpError, json, type Me, type Route, signedIn } from "../http.ts";
import type { NodeClient } from "../llm.ts";
import type { Models } from "../models.ts";
import type { Settings } from "../settings.ts";
import { daysBetween, isDay, type Period, PERIODS, resolve, Zone } from "./calendar.ts";
import { REMOVED, Reports, type Scope, type Usage } from "./report.ts";

const DAY = 86_400_000;
const MAX_DAYS = 3660;
/** Over how many days a model's share is shown. */
const SHARE_DAYS = 30;
/** How long the models page waits for a node that may be off. */
const NODE_WAIT_MS = 1500;

export interface UsageDeps {
  accounts: Accounts;
  reports: Reports;
  models: Models;
  settings: Settings;
  node: NodeClient;
  now: () => number;
}

function zoneOf(q: URLSearchParams): Zone {
  const name = q.get("tz") ?? "UTC";
  try {
    if (name.length <= 64) return new Zone(name);
  } catch {
    // unknown
  }
  throw new HttpError(400, "unknown time zone", "tz");
}

function periodOf(q: URLSearchParams): Period {
  const kind = q.get("period") ?? "30d";
  const named = PERIODS.find((p) => p === kind);
  if (named) return { kind: named };
  const [from, to] = [q.get("from"), q.get("to")];
  if (kind !== "custom" || !isDay(from) || !isDay(to)) throw new HttpError(400, "unknown period", "period");
  const days = daysBetween(from, to);
  if (days < 0) throw new HttpError(400, "The first day is after the last one.", "from");
  if (days >= MAX_DAYS) throw new HttpError(400, "That's more than ten years.", "from");
  return { kind, from, to };
}

export function usageRoutes(d: UsageDeps): Route[] {
  const { accounts, reports, models } = d;

  async function report(c: Call, who: Me, scope: Scope): Promise<{ page: object; usage: Usage }> {
    const [zone, asked] = [zoneOf(c.url.searchParams), periodOf(c.url.searchParams)];
    const first = reports.first(scope);
    const period = resolve(asked, zone, d.now(), first);
    const usage = await reports.usage(scope, period, first, scope !== "everyone");
    who.check(); // the session can have ended meanwhile
    const { total, before, categories, series } = usage;
    return { usage, page: { from: period.from, to: period.to, days: period.days, unit: period.unit, tz: zone.name, total, before, categories, series, everUsed: first !== null, anyPrices: models.anyPrices } };
  }
  const person = (u: UserRow) => ({ id: u.id, name: u.name, email: u.email, role: u.role, disabled: u.disabled === 1, createdAt: u.created_at });

  return [
    signedIn("GET", "/api/usage", async (c, who) => json((await report(c, who, { person: who.user.id })).page)),

    admin("GET", "/api/admin/usage", async (c, who) => {
      const { usage, page } = await report(c, who, "everyone");
      const last = reports.lastUse();
      const used = new Map(usage.people.map((p) => [p.id, p]));
      const none = { tokens: 0, input: 0, cached: 0, disk: 0, output: 0, requests: 0, value: { usd: null, unpriced: 0 } };
      const people = accounts.people().map((u) => ({ ...person(u), ...(used.get(u.id) ?? none), lastUse: last.get(u.id) ?? null }));
      return json({ ...page, people, removed: used.has(REMOVED) ? { ...used.get(REMOVED), lastUse: last.get(REMOVED) ?? null } : null });
    }),

    admin("GET", "/api/admin/usage/:id", async (c, who) => {
      const id = c.params.id!;
      const u = id === REMOVED ? null : accounts.user(id);
      if (id !== REMOVED && !u) throw new HttpError(404, "This account doesn't exist any more.");
      const { page } = await report(c, who, u ? { person: u.id } : "removed");
      return json({ ...page, person: u && { ...person(u), lastUse: reports.lastUse().get(u.id) ?? null } });
    }),

    admin("GET", "/api/admin/models", async (_c, who) => {
      // Asked anew, but a node that is switched off doesn't answer at all.
      const reached = await Promise.race([d.node.refresh(true).then(() => true, () => false), Bun.sleep(NODE_WAIT_MS).then(() => false)]);
      who.check();
      return json({ ...cards(reached), shareDays: SHARE_DAYS });
    }),

    admin("PATCH", "/api/admin/models", (c) => {
      models.change(String(c.body.id ?? ""), { name: c.body.name, prices: c.body.prices });
      return json(cards(d.node.status().reachable));
    }),

    admin("GET", "/api/admin/settings", () => json(server())),

    admin("PATCH", "/api/admin/settings", (c) => {
      d.settings.change(c.body);
      return json(server());
    }),
  ];

  function cards(reached: boolean) {
    const used = reports.byModel(d.now() - SHARE_DAYS * DAY);
    const all = [...used.values()].reduce((a, b) => a + b, 0);
    const offered = new Map(d.node.offered().map((m) => [m.id, m]));
    return {
      models: models.all().map((m) => {
        const o = offered.get(m.id);
        const tokens = used.get(m.id) ?? 0;
        return { ...m, state: !reached ? "offline" : !o ? "gone" : o.status === undefined || o.status === "ready" ? "online" : "offline", tokens, share: all > 0 ? tokens / all : 0 };
      }),
    };
  }

  function server() {
    return { settings: d.settings.view(), tokensPerS: d.node.queue?.tokensPerS ?? null };
  }
}
