// The usage part of the API (INF-9): everyone's own, and for admins everyone's, the models' cards and the server's
// settings. Only numbers: a chat can't be reached from here.

import type { Accounts, UserRow } from "../accounts/store.ts";
import { admin, type Call, HttpError, json, type Me, type Route, signedIn } from "../http.ts";
import type { Models } from "../models.ts";
import type { NodePool } from "../nodes/pool.ts";
import type { Settings } from "../settings.ts";
import { daysBetween, isDay, type Period, PERIODS, resolve, Zone } from "./calendar.ts";
import { REMOVED, Reports, type Scope, type Usage } from "./report.ts";
import { type Filter, OUTCOMES, type Place, Requests, SOURCES } from "./requests.ts";

const DAY = 86_400_000;
const MAX_DAYS = 3660;
/** Over how many days a model's share is shown. */
const SHARE_DAYS = 30;
/** How long the models page waits for nodes that may be off. */
const NODE_WAIT_MS = 1500;
/** Requests at a time in the admin's list. */
const REQUESTS = 50;

export interface UsageDeps {
  accounts: Accounts;
  reports: Reports;
  requests: Requests;
  models: Models;
  settings: Settings;
  nodes: NodePool;
  now: () => number;
}

export function zoneOf(q: URLSearchParams): Zone {
  const name = q.get("tz") ?? "UTC";
  try {
    if (name.length <= 64) return new Zone(name);
  } catch {
    // unknown
  }
  throw new HttpError(400, "unknown time zone", "tz");
}

export function periodOf(q: URLSearchParams): Period {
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

/** The filters of the list of requests; one that isn't there leaves everything in. */
function filterOf(q: URLSearchParams): Filter {
  const one = <T extends string>(name: string, of: readonly T[]): T | undefined => {
    const v = q.get(name);
    if (v === null) return undefined;
    return of.find((x) => x === v) ?? refuse(name);
  };
  const id = (name: string): string | undefined => {
    const v = q.get(name);
    if (v === null) return undefined;
    return /^[A-Za-z0-9]{1,32}$/.test(v) ? v : refuse(name);
  };
  const via = q.get("via");
  const key = /^key:(.{1,64})$/.exec(via ?? "")?.[1];
  return {
    person: id("person"), node: id("node"), source: one("cache", SOURCES), outcome: one("outcome", OUTCOMES),
    ...(key ? { category: "key" as const, key } : { category: one("via", ["chat", "title", "key"] as const) }),
  };
}
function refuse(field: string): never {
  throw new HttpError(400, "unknown filter", field);
}

/** "<time>-<id>" of the last request one has. */
function placeOf(raw: string | null): Place | undefined {
  if (raw === null) return undefined;
  const [, at, id] = /^(\d{1,15})-(\d{1,15})$/.exec(raw) ?? refuse("before");
  return { at: Number(at), id: Number(id) };
}

export function usageRoutes(d: UsageDeps): Route[] {
  const { accounts, reports, requests, models } = d;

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
      const none = { tokens: 0, input: 0, cached: 0, disk: 0, output: 0, requests: 0, first: null, value: { usd: null, unpriced: 0 } };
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

    // `before`: older ones than that. `also`: how these are doing now, whatever the filters.
    admin("GET", "/api/admin/requests", (c) => {
      const q = c.url.searchParams;
      const [asked, now] = [periodOf(q), d.now()];
      const { spans } = resolve(asked, zoneOf(q), now, null);
      const span = { start: asked.kind === "all" ? 0 : spans[0]!.start, end: spans.at(-1)!.end };
      const before = placeOf(q.get("before"));
      const also = (q.get("also") ?? "").split(",").filter((x) => /^\d{1,15}$/.test(x)).slice(0, 200).map(Number);
      const { ids, more } = requests.page(filterOf(q), span, REQUESTS, before);
      const names = new Map(accounts.people().map((u) => [u.id, u.name]));
      const nodeNames = new Map<string, string>();
      const nodeName = (id: string) => nodeNames.get(id) ?? nodeNames.set(id, d.nodes.nameOf(id)).get(id)!;
      const show = (list: number[]) => requests.rows(list, now).map(({ person, node, ...r }) => ({
        ...r, person: person && { id: person, name: names.get(person) ?? "" }, modelName: models.nameOf(r.model), node: node && nodeName(node),
      }));
      const { nodes, people, removed, keys } = requests.choices();
      const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
      return json({
        requests: show(ids), more, also: show(also),
        choices: { people: people.map((id) => ({ id, name: names.get(id) ?? "" })).sort(byName), removed, keys: keys.sort(byName), nodes: nodes.map((id) => ({ id, name: nodeName(id) })).sort(byName) },
      });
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
      d.nodes.limitsChanged();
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
