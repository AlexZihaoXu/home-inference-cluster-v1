// The pages about electricity (INF-30): everyone's own kWh, and for admins everyone's, what it cost, the prices of each place, and
// where each node is.

import type { Accounts } from "../accounts/store.ts";
import { admin, type Call, HttpError, json, type Me, type Route, signedIn } from "../http.ts";
import { resolve } from "../usage/calendar.ts";
import { REMOVED, type Reports } from "../usage/report.ts";
import { periodOf, zoneOf } from "../usage/routes.ts";
import { type Energy, IDLE, OTHER, perToken, type Used } from "./energy.ts";
import type { Models } from "../models.ts";
import type { Meter } from "./meter.ts";
import type { NodePool } from "../nodes/pool.ts";
import type { NodeStore } from "../nodes/store.ts";
import { machineOf, planOf, type Plans } from "./plan.ts";
import { Pricing } from "./price.ts";
import type { TokenEnergy } from "./tokens.ts";

export interface ElectricityDeps {
  accounts: Accounts;
  energy: Energy;
  tokens: TokenEnergy;
  models: Pick<Models, "nameOf">;
  meter: Meter;
  plans: Plans;
  nodes: Pick<NodePool, "all" | "get" | "nameOf">;
  changes: Pick<NodeStore, "note">;
  reports: Reports;
  now: () => number;
}

export function electricityRoutes(d: ElectricityDeps): Route[] {
  const plan = () => {
    const { currency, places } = d.plans.get();
    const pricing = new Pricing(d.plans.get());
    const here = d.nodes.all().filter((n) => n.row.keys.inference).map((n) => ({ name: n.name, place: d.plans.placeOf(n.id).id }));
    return json({
      plan: { currency, places },
      now: { watts: d.meter.watts, cents: Object.fromEntries(places.map((p) => [p.id, pricing.at(p.id, d.now())])) },
      nodes: Object.fromEntries(places.map((p) => [p.id, here.filter((n) => n.place === p.id).map((n) => n.name)])),
    });
  };
  const nodeOf = (c: Call) => {
    const n = d.nodes.get(c.params.id!);
    if (!n) throw new HttpError(404, "This node isn't here any more.");
    return n;
  };
  const node = (id: string) => json({ machine: d.plans.machine(id), place: d.plans.placeOf(id).id, places: d.plans.get().places.map((p) => ({ id: p.id, name: p.name })), watts: d.meter.wattsOf(id) });

  /** `who`: only that person's, or that of the accounts that were removed. What it costs is for admins. */
  async function report(c: Call, me: Me, who?: string) {
    const [zone, asked] = [zoneOf(c.url.searchParams), periodOf(c.url.searchParams)];
    d.meter.save(); // up to now
    const since = d.energy.since();
    const { from, to, days, unit, spans } = resolve(asked, zone, d.now(), since);
    const plan = d.plans.get();
    const all = me.user.role === "admin" ? new Pricing(plan) : null;
    const pricing = all?.any ? all : null;
    const { total, unpricedWh, by, byNode, series } = await d.energy.report(spans, pricing, who);
    // Of the same time, for what a token costs.
    const measured = since === null ? [] : spans.filter((s) => s.end > since).map((s) => ({ start: Math.max(s.start, since), end: s.end }));
    const output = await d.reports.output(who === undefined ? "everyone" : who === REMOVED ? "removed" : { person: who }, measured);
    // The model's, from everyone's requests: whose page it is makes no difference.
    const models = spans.length ? d.tokens.report({ start: spans[0]!.start, end: spans.at(-1)!.end }, pricing).map((m) => ({ ...m, name: d.models.nameOf(m.id) })) : [];
    me.check(); // the session can have ended meanwhile
    const none: Used = { wh: 0, cost: pricing && 0 };
    const page = { from, to, days, unit, tz: zone.name, since, currency: pricing && plan.currency, total, unpricedWh, output, ...perToken({ total, unpricedWh }, output), models };
    if (who !== undefined) return json({ ...page, idle: null, other: null, people: [], removed: null, nodes: [], series: series.map((s) => ({ ...s, parts: {} })) });
    const people = d.accounts.people().flatMap((u) => (by.has(u.id) ? [{ id: u.id, name: u.name, ...by.get(u.id)! }] : []));
    const nodes = [...byNode].map(([id, used]) => ({ id, name: d.nodes.nameOf(id), ...used })).sort((a, b) => b.wh - a.wh);
    return json({ ...page, nodes, idle: by.get(IDLE) ?? none, other: by.get(OTHER) ?? none, people: people.sort((a, b) => b.wh - a.wh), removed: by.get(REMOVED) ?? null, series });
  }

  return [
    signedIn("GET", "/api/electricity", (c, me) => report(c, me, me.user.id)),
    admin("GET", "/api/admin/electricity/plan", plan),
    admin("PUT", "/api/admin/electricity/plan", (c) => {
      d.plans.setPlaces(planOf(c.body), d.nodes.nameOf.bind(d.nodes));
      return plan();
    }),
    admin("GET", "/api/admin/nodes/:id/electricity", (c) => node(nodeOf(c).id)),
    admin("PUT", "/api/admin/nodes/:id/electricity", (c, me) => {
      const n = nodeOf(c);
      const [machine, was] = [machineOf(c.body.machine), d.plans.placeOf(n.id)];
      if (typeof c.body.place !== "string") throw new HttpError(400, "Choose a place.", "place");
      d.plans.setNode(n.id, machine, c.body.place, d.now());
      const is = d.plans.placeOf(n.id);
      if (is.id !== was.id) d.changes.note(me.user.id, { id: n.id, name: n.name }, `Electricity prices of ${is.name}`);
      return node(n.id);
    }),
    admin("GET", "/api/admin/electricity", (c, me) => report(c, me)),
    admin("GET", "/api/admin/electricity/:id", (c, me) => {
      const id = c.params.id!;
      if (id !== REMOVED && !d.accounts.user(id)) throw new HttpError(404, "This account doesn't exist any more.");
      return report(c, me, id);
    }),
  ];
}
