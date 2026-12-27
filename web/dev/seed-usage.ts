// Fills a web server's database with made-up people and months of made-up use, for looking at the usage pages. Straight
// into the file (the API can't back-date use); the server may be running. Only for throwaway and mock setups: it refuses a
// database that already has some use, unless it is told to add to it.
//
//   bun web/dev/seed-usage.ts <path to web.sqlite> [--people 12] [--months 14] [--rows <about how many>] [--keys] [--nodes] [--electricity <days>] [--add]
//
// The accounts have no password, so nobody can sign in with them. The first account that is there already (the admin) gets
// use too. --keys: also some API keys (nobody has them, so they can't be used), one of them deleted since. --nodes: on two
// nodes, the first one that is there already and one that was removed. Electricity is there for the last 100 days (0: none), with
// made-up prices for the last 90 unless there are some already.

import { Database } from "bun:sqlite";
import { addRow, rowOf, TokenEnergy, type TokenEntry } from "../server/src/electricity/tokens.ts";

const args = Bun.argv.slice(2);
const option = (name: string, otherwise: number) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? otherwise : Number(args[i + 1]);
};
const path = args[0];
if (!path || path.startsWith("--")) {
  console.error("usage: bun seed-usage.ts <path to web.sqlite> [--people n] [--months n] [--rows n] [--keys] [--nodes] [--electricity days] [--add]");
  process.exit(2);
}
const db = new Database(path, { strict: true, create: false });
db.exec("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000");
if (!args.includes("--add") && db.query("SELECT 1 FROM usage LIMIT 1").get()) {
  console.error("seed-usage: this database has use already; --add mixes made-up use into it");
  process.exit(1);
}

// The same numbers each time.
let state = 20261222;
const random = () => {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
};
const between = (a: number, b: number) => a + (b - a) * random();
const id = () => Array.from({ length: 16 }, () => "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"[Math.floor(random() * 62)]).join("");

const NAMES = ["Grace Example", "Linus Sample", "Mei Lin", "Omar Test", "Priya Placeholder", "Jonas", "Sofía Muestra", "Tariq Demo", "Yuki Rei", "Zoë van der Voorbeeld-Achternaam", "Noor", "Emil Prøve", "Ines", "Kofi Dummy", "Lea Muster", "Pavel Vzor", "Ruth", "Sam Specimen", "Uma", "Viktor Próba"];
const now = Date.now();
const DAY = 86_400_000;
const months = option("months", 14);
const start = now - months * 30.4 * DAY;

/** How much someone writes, when they began, and until when. */
interface Habit { user: string; perDay: number; from: number; to: number; night: number; keys: Array<{ id: string; name: string; share: number }> }
const habits: Habit[] = [];
const first = db.query<{ id: string }, []>("SELECT id FROM users ORDER BY rowid LIMIT 1").get();
const keys = args.includes("--keys");
if (first) habits.push({ user: first.id, perDay: 22, from: start, to: now, night: 0.3, keys: keys ? [{ id: "k1", name: "Laptop", share: 0.22 }, { id: "k2", name: "Home automation", share: 0.12 }, { id: "k3", name: "Notes plugin", share: 0.05 }] : [] });
for (let i = 0; i < option("people", 12); i++) {
  const [user, name] = [id(), NAMES[i % NAMES.length]! + (i >= NAMES.length ? ` ${Math.floor(i / NAMES.length) + 1}` : "")];
  const from = start + (now - start) * random() ** 1.6 * 0.9;
  const email = `${name.normalize("NFD").replace(/[^A-Za-z ]/g, "").toLowerCase().trim().replace(/ +/g, ".")}@example.com`;
  db.query("INSERT INTO users (id, name, email, email_key, role, created_at, last_used_at) VALUES (?, ?, ?, ?, 'user', ?, ?)").run(user, name, email, email, Math.round(from), Math.round(now - random() * 5 * DAY));
  if (i % 6 === 5) continue; // has never written anything
  habits.push({ user, perDay: 30 * 0.72 ** i + 0.6, from, to: i % 5 === 3 ? now - 45 * DAY : now, night: random() * 0.5, keys: keys && i % 4 === 1 ? [{ id: `k${10 + i}`, name: "Scripts", share: 0.5 }] : [] });
}

// All but one are still there.
for (const h of habits) for (const k of h.keys) if (k.id !== "k3") db.query("INSERT INTO api_keys (id, user_id, name, hash, tail, created_at, last_used_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(k.id, h.user, k.name, `seed-${k.id}`, k.id.padStart(4, "x"), Math.round(h.from), Math.round(h.to - between(0, 20) * 3_600_000));

const models = db.query<{ id: string }, []>("SELECT id FROM models ORDER BY rowid").all().map((m) => m.id);
const main = models[0] ?? "a-model";
const other = models[1] ?? main;

const nodes = args.includes("--nodes") ? [db.query<{ id: string }, []>("SELECT id FROM nodes ORDER BY rowid LIMIT 1").get()?.id ?? id(), id()] : [];
if (nodes[1]) db.query("INSERT INTO node_changes (at, node_id, node_name, what) VALUES (?, ?, 'Old workstation', 'Removed')").run(now, nodes[1]);

const lines = new Map<string, number>();
const lineOf = (user: string, category: string, key: { id: string; name: string } | null, model: string, counts = 1) => {
  const node = counts && nodes.length ? nodes[random() < 0.7 ? 0 : 1]! : null;
  const what = JSON.stringify([user, category, key?.id, model, counts, node]);
  let line = lines.get(what);
  if (line === undefined) {
    const old = node ? null : db.query<{ id: number }, [string, string, string, string, number]>("SELECT id FROM usage_lines WHERE user_id = ? AND category = ? AND model = ? AND ifnull(key_id, '') = ? AND counts = ?").get(user, category, model, key?.id ?? "", counts);
    line = old?.id ?? Number(db.query("INSERT INTO usage_lines (user_id, category, key_id, key_name, model, counts) VALUES (?, ?, ?, ?, ?, ?)").run(user, category, key?.id ?? null, key?.name ?? null, model, counts).lastInsertRowid);
    if (node) db.query("UPDATE usage_lines SET node_id = ? WHERE id = ?").run(node, line);
    lines.set(what, line);
  }
  return line;
};
const insert = db.query("INSERT INTO usage (line, at, input, cached, disk, added, output, thinking, estimated, waited, first, paused, wrote, took, outcome, error) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)");
/** The requests of the first quarter say nothing about how they went, like those from before there was a list of them. */
const listed = start + (now - start) / 4;
const ERRORS = ["engine_error", "context_length_exceeded", "unreachable", "queue_full", "server_stopped"];

type Row = Array<number | string | null>;
/** One request with all its numbers. */
function request(line: (counts: number) => number, at: number, input: number, cached: number, output: number): Row {
  [at, input, cached, output] = [at, input, cached, output].map(Math.round) as [number, number, number, number];
  const luck = random();
  if (at < listed) return [line(1), at, input, cached, null, null, output, luck < 0.02 ? 1 : 0, null, null, null, null, null, null, null];
  const disk = random() < 0.2 ? cached : random() < 0.1 ? Math.round(cached * random()) : 0;
  const waited = random() < 0.14 ? between(400, 30_000) : between(0, 6);
  if (luck < 0.012) return [line(0), at, 0, 0, null, null, 0, 0, waited, null, 0, null, waited + between(10, 900), "failed", ERRORS[Math.floor(random() * 4)]!].map((x) => (typeof x === "number" ? Math.round(x) : x));
  const first = waited + 90 + (input - cached) / 1.45 + disk / 22;
  const stops = luck < 0.05;
  const breaks = luck > 0.995;
  const wrote = (output / between(34, 58)) * 1000;
  const paused = output > 2048 && random() < 0.4 ? between(2000, 40_000) : 0;
  return [line(1), at, input, cached, disk, input - cached, output, stops || breaks ? 1 : 0, waited, first, paused, stops || breaks ? null : wrote, first + wrote + paused + 20, stops ? "stopped" : breaks ? "failed" : "done", breaks ? ERRORS[4]! : null]
    .map((x) => (typeof x === "number" ? Math.round(x) : x));
}

const plain = habits.reduce((n, h) => n + (h.perDay * (h.to - h.from)) / DAY, 0) * 2.44;
const more = option("rows", plain) / plain;
const rows: Row[] = [];
for (const h of habits) {
  for (let day = h.from; day < h.to; day += DAY) {
    const weekday = new Date(day).getDay();
    const busy = (weekday === 0 || weekday === 6 ? 0.35 : 1) * between(0.1, 1.9) * (random() < 0.12 ? 0 : 1) * (0.6 + (0.8 * (day - start)) / (now - start));
    for (let k = h.perDay * busy * more; k > random(); k--) {
      const hour = random() < h.night ? between(19, 24.9) : between(8.5, 18.5);
      let at = new Date(day).setHours(0, 0, 0, 0) + hour * 3_600_000;
      const key = h.keys.find((x) => random() < x.share) ?? null;
      const model = at > now - 200 * DAY || random() < 0.3 ? main : other;
      // A chat goes on for a while: each message brings the ones before along, mostly cached.
      let input = between(1800, 3200);
      for (let turn = 0, turns = key ? 1 : 1 + Math.floor(random() ** 2 * 5); turn < turns && at < now; turn++) {
        const cached = turn === 0 ? 1500 * (random() < 0.7 ? 1 : 0) : input * between(0.85, 0.98);
        const output = Math.exp(between(4.2, 8.2));
        rows.push(request((counts) => lineOf(h.user, key ? "key" : "chat", key, model, counts), at, input + between(20, 400), cached, output));
        if (turn === 0 && !key && at + 40_000 < now) rows.push(request((counts) => lineOf(h.user, "title", null, model, counts), at + 40_000, between(180, 700), 0, between(4, 12)));
        input += output + between(50, 1500);
        at += between(1, 12) * 60_000;
      }
    }
  }
}
rows.sort((a, b) => Number(a[1]) - Number(b[1]));
db.transaction(() => rows.forEach((r) => insert.run(...r)))();

// What all that needed, by quarter of an hour (server/src/electricity).
const QUARTER = 15 * 60_000;
const measured = Math.floor((now - option("electricity", 100) * DAY) / QUARTER) * QUARTER;
const energy = new Map<string, { at: number; who: string; wh: number }>();
const used = (at: number, who: string, wh: number) => {
  at = Math.floor(at / QUARTER) * QUARTER;
  const e = energy.get(`${at} ${who}`);
  if (e) e.wh += wh;
  else energy.set(`${at} ${who}`, { at, who, wh });
};
if (measured < now - QUARTER) {
  const users = new Map([...lines].map(([what, line]) => [line, (JSON.parse(what) as [string])[0]]));
  for (const r of rows) {
    const [line, at, input, cached, , , output] = r as number[];
    // Above idle, in Wh: 260 W while it reads and writes, a third less because others often write at the same time.
    if (at! >= measured) used(at!, users.get(line!)!, (((input! - cached!) / 1450 + output! / 45) * 260 * 0.67) / 3600);
  }
  // What a token needs: only the finished ones say it.
  const models = new Map([...lines].map(([what, line]) => [line, (JSON.parse(what) as string[])[3]!]));
  const rates = new Map<string, TokenEntry>();
  for (const r of rows) {
    const [line, at, input, cached, , , output, estimated] = r as number[];
    if (at! < measured || estimated || !output || (r[14] ?? "done") !== "done") continue;
    const model = models.get(line!)!;
    const [quarter, luck] = [Math.floor(at! / QUARTER) * QUARTER, between(0.6, 1.4) * 0.067 * (model === main ? 1 : 0.6)];
    const row = rowOf({ fresh: input! - cached!, cached: cached!, output }, { read: (0.08 + (input! - cached!) / 1450 + cached! / 90_000) * luck, wrote: (output / 45) * luck });
    const e = rates.get(`${quarter} ${model}`);
    if (e) addRow(e.row, row);
    else rates.set(`${quarter} ${model}`, { at: quarter, node: nodes[0] ?? "seed", model, row });
  }
  new TokenEnergy(db).add(rates.values());
  for (let at = measured; at < now; at += QUARTER) {
    if (at > now - 41 * DAY && at < now - 40 * DAY) continue; // it was off
    used(at, "idle", between(11.4, 12.2) * Math.min(1, (now - at) / QUARTER));
    if (random() < 0.03) used(at, "other", between(1, 40));
    if (at < now - 60 * DAY && random() < 0.05) used(at, "removed", between(1, 20));
  }
  const node = nodes[0] ?? db.query<{ id: string }, []>("SELECT id FROM nodes ORDER BY rowid LIMIT 1").get()?.id ?? "seed";
  const put = db.query("INSERT INTO energy (at, node_id, who, wh) VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET wh = wh + excluded.wh");
  // Two nodes: a part of it is on the second one, which is somewhere else.
  const second = nodes[1] ?? null;
  db.transaction(() => energy.forEach((e) => second ? (put.run(e.at, node, e.who, e.wh * 0.7), put.run(e.at, second, e.who, e.wh * 0.3)) : put.run(e.at, node, e.who, e.wh)))();
  const day = (ago: number) => new Date(now - ago * DAY).toISOString().slice(0, 10);
  const more = { added: 2.4, losses: 4, tax: 8, rebate: 0 };
  const night = (cheap: number, dear: number, middle: number) => [{ from: "00:00", price: cheap }, { from: "07:00", price: dear }, { from: "11:00", price: middle }, { from: "17:00", price: dear }, { from: "19:00", price: cheap }];
  db.query("INSERT OR IGNORE INTO settings (id, value) VALUES ('electricity', ?)").run(JSON.stringify({
    currency: "USD",
    nodes: second ? { [second]: { machine: { idleW: 35, workingW: 70, efficiency: 92 }, stays: [{ from: 0, place: "cabin" }] } } : {},
    places: [{ id: "first", name: "Home", price: {
      tz: "America/New_York", holidays: [day(20)],
      sheets: [{ from: day(90), weekday: night(9, 19, 14), weekend: [{ from: "00:00", price: 9 }], ...more }, { from: day(35), weekday: night(10, 24, 16), weekend: [{ from: "00:00", price: 10 }], ...more }],
    } }, ...(second ? [{ id: "cabin", name: "Cabin", price: { tz: "America/Los_Angeles", holidays: [], sheets: [{ from: day(90), weekday: [{ from: "00:00", price: 31 }], weekend: [{ from: "00:00", price: 31 }], ...more }] } }] : [])],
  }));
}
console.log(`seed-usage: ${rows.length} requests of ${habits.length} people over ${months} months`);
db.close();
