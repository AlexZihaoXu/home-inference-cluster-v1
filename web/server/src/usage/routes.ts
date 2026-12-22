// The usage part of the API (INF-9): everyone's own, and for admins everyone's, the models' cards and the server's
// settings. Only numbers: a chat can't be reached from here.

import type { Accounts, UserRow } from "../accounts/store.ts";
import { admin, type Call, HttpError, json, type Me, type Route, signedIn } from "../http.ts";
import type { Models } from "../models.ts";
import type { NodePool } from "../nodes/pool.ts";
import type { Settings } from "../settings.ts";
import { daysBetween, isDay, type Period, PERIODS, resolve, Zone } from "./calendar.ts";
import { REMOVED, Reports, type Scope, type Usage } from "./report.ts";

const DAY = 86_400_000;
const MAX_DAYS = 3660;
/** Over how many days a model's share is shown. */
const SHARE_DAYS = 30;
/** How long the models page waits for nodes that may be off. */
const NODE_WAIT_MS = 1500;

export interface UsageDeps {
  accounts: Accounts;
  reports: Reports;
  models: Models;
  settings: Settings;
  nodes: NodePool;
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
      await Promise.race([d.nodes.look(0), Bun.sleep(NODE_WAIT_MS)]);
      who.check();
      return json({ ...cards(), shareDays: SHARE_DAYS });
    }),

    admin("PATCH", "/api/admin/models", (c) => {
      models.change(String(c.body.id ?? ""), { name: c.body.name, prices: c.body.prices });
      return json(cards());
    }),

    // The model replies use. Null: whichever can be used.
    admin("POST", "/api/admin/models/default", (c) => {
      const id = c.body.id;
      if (id !== null && (typeof id !== "string" || !models.has(id))) throw new HttpError(404, "This model isn't known here.");
      models.choose(id);
      return json(cards());
    }),

    admin("GET", "/api/admin/settings", () => json(server())),

    admin("PATCH", "/api/admin/settings", (c) => {
      d.settings.change(c.body);
      return json(server());
    }),
  ];

  function cards() {
    const used = reports.byModel(d.now() - SHARE_DAYS * DAY);
    const all = [...used.values()].reduce((a, b) => a + b, 0);
    const offered = new Set(d.nodes.models().map((m) => m.id));
    // While a node can't be asked, what it has is still there as far as anyone knows.
    const silent = d.nodes.all().some((n) => (n.unknown || n.problem) && !n.row.paused && n.row.keys.inference);
    return {
      chosen: models.chosen,
      current: d.nodes.current()?.id ?? null,
      models: models.all().map((m) => {
        const tokens = used.get(m.id) ?? 0;
        const state = d.nodes.canUse(m.id) ? "online" : offered.has(m.id) || silent ? "offline" : "gone";
        return { ...m, state, nodes: d.nodes.nodesOf(m.id), tokens, share: all > 0 ? tokens / all : 0 };
      }),
    };
  }

  function server() {
    return { settings: d.settings.view(), tokensPerS: d.nodes.tokensPerS };
  }
}
