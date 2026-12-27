// The electricity plan while it's being edited: what's in the fields as text, and back. The rules are the server's
// (server/src/electricity); here is only what it takes to read numbers and to draw a day.

import type { ElectricityPlan, ElectricityPrice, MachineEstimate, PricePiece, PriceSheet } from "@/lib/api";

let last = 0;
const key = () => ++last;

export interface PieceDraft { key: number; from: string; price: string }
export const EXTRAS = ["added", "losses", "tax", "rebate"] as const;
export type Extra = (typeof EXTRAS)[number];
export interface SheetDraft extends Record<Extra, string> {
  key: number;
  from: string;
  weekday: PieceDraft[];
  weekend: PieceDraft[];
  /** Weekends and holidays have prices of their own; else `weekend` doesn't count. */
  apart: boolean;
}
export interface PriceDraft { tz: string; sheets: SheetDraft[]; holidays: string[] }
export const MACHINE = ["idleW", "workingW", "efficiency"] as const;
export type MachineDraft = Record<(typeof MACHINE)[number], string>;
export interface PlaceDraft { id: string; name: string; price: PriceDraft | null }
export interface PlanDraft { currency: string; places: PlaceDraft[] }

const pieces = (list: PricePiece[]): PieceDraft[] => list.map((p) => ({ key: key(), from: p.from, price: String(p.price) }));
const sheetDraft = (s: PriceSheet): SheetDraft => ({
  key: key(), from: s.from, weekday: pieces(s.weekday), weekend: pieces(s.weekend), apart: JSON.stringify(s.weekday) !== JSON.stringify(s.weekend),
  added: String(s.added), losses: String(s.losses), tax: String(s.tax), rebate: String(s.rebate),
});
const priceDraft = (p: ElectricityPrice): PriceDraft => ({ tz: p.tz, holidays: p.holidays, sheets: p.sheets.map(sheetDraft) });
export const draftOf = (p: ElectricityPlan): PlanDraft => ({ currency: p.currency, places: p.places.map((x) => ({ ...x, price: x.price && priceDraft(x.price) })) });
export const machineDraft = (m: MachineEstimate): MachineDraft => ({ idleW: String(m.idleW), workingW: String(m.workingW), efficiency: String(m.efficiency) });

/** Its name is still to be given. */
export const newPlace = (): PlaceDraft => ({ id: Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join(""), name: "", price: null });
/** One price for every hour, to begin with; what it is, one has to say. */
export const flat = (tz: string, today: string): PriceDraft => ({
  tz, holidays: [],
  sheets: [{ key: key(), from: today, weekday: [{ key: key(), from: "00:00", price: "" }], weekend: [], apart: false, added: "0", losses: "0", tax: "0", rebate: "0" }],
});

const again = (list: PieceDraft[]) => list.map((p) => ({ ...p, key: key() }));
/** Weekends begin with what weekdays have. */
export const setApart = (s: SheetDraft, apart: boolean): SheetDraft => ({ ...s, apart, weekend: apart ? again(s.weekday) : s.weekend });

const nextDay = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
/** The last sheet once more, from today or, if there are later ones, the day after them. */
export function addSheet(p: PriceDraft, today: string): { price: PriceDraft; added: SheetDraft } {
  const [newest] = [...p.sheets].sort((a, b) => (a.from < b.from ? 1 : -1));
  const added = { ...newest!, key: key(), from: newest!.from >= today ? nextDay(newest!.from) : today, weekday: again(newest!.weekday), weekend: again(newest!.weekend) };
  return { price: { ...p, sheets: [...p.sheets, added] }, added };
}

const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const isTime = (t: string) => /^\d\d:\d\d$/.test(t);
/** One more piece: in the middle of what is left of the day after the last one, with its price. */
export function addPiece(list: PieceDraft[]): PieceDraft[] {
  const end = byTime(list).at(-1)!;
  const from = isTime(end.from) ? minutes(end.from) : 0;
  const at = Math.min(1425, from + Math.max(15, Math.round((1440 - from) / 2 / 60) * 60));
  return [...list, { key: key(), from: `${String(Math.floor(at / 60)).padStart(2, "0")}:${String(at % 60).padStart(2, "0")}`, price: end.price }];
}
export const byTime = (list: PieceDraft[]) => [...list].sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));

const numberIn = (text: string): number | null => {
  const t = text.trim().replace(",", ".");
  return /^(\d+\.?\d*|\.\d+)$/.test(t) ? Number(t) : null;
};

/** In the order the server wants. */
export const sorted = (d: PlanDraft): PlanDraft => ({
  ...d,
  places: d.places.map((p) => ({
    ...p,
    price: p.price && { ...p.price, sheets: [...p.price.sheets].sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0)).map((s) => ({ ...s, weekday: byTime(s.weekday), weekend: byTime(s.weekend) })) },
  })),
});

type Wrong = { field: string; error: string };
/** Reads numbers; the first that isn't one is `wrong`. */
function reader() {
  const r = {
    wrong: null as Wrong | null,
    read(field: string, text: string, example: string) {
      const n = numberIn(text);
      if (n === null) r.wrong ??= { field, error: `Use a number like ${example}.` };
      return n ?? 0;
    },
  };
  return r;
}

/** What to send, or the first field that isn't a number, by the path the server would give it. `d` is sorted. */
export function planOf(d: PlanDraft): { plan: ElectricityPlan } | Wrong {
  const r = reader();
  const list = (path: string, l: PieceDraft[]) => l.map((p, i) => ({ from: p.from, price: r.read(`${path}.${i}.price`, p.price, "12.5") }));
  const places = d.places.map(({ id, name, price: p }, n) => ({
    id, name: name.trim(),
    price: p && {
      tz: p.tz.trim(), holidays: [...p.holidays].sort(),
      sheets: p.sheets.map((s, i) => {
        const at = `places.${n}.price.sheets.${i}`;
        const weekday = list(`${at}.weekday`, s.weekday);
        return {
          from: s.from, weekday, weekend: s.apart ? list(`${at}.weekend`, s.weekend) : weekday,
          added: r.read(`${at}.added`, s.added, "2.5"), losses: r.read(`${at}.losses`, s.losses, "3"), tax: r.read(`${at}.tax`, s.tax, "13"), rebate: r.read(`${at}.rebate`, s.rebate, "10"),
        };
      }),
    },
  }));
  return r.wrong ?? { plan: { currency: d.currency.trim().toUpperCase(), places } };
}
export function machineOf(d: MachineDraft): { machine: MachineEstimate } | Wrong {
  const r = reader();
  const machine = { idleW: r.read("machine.idleW", d.idleW, "30"), workingW: r.read("machine.workingW", d.workingW, "75"), efficiency: r.read("machine.efficiency", d.efficiency, "90") };
  return r.wrong ?? { machine };
}

/** Which field on the page an error of the server is about: the one it names or, where that has none, the closest. */
export function fieldOf(path: string | undefined, d: PlanDraft): string {
  if (path === "currency" || path === "places") return path;
  const place = /^places\.(\d+)\.(.+)$/.exec(path ?? "");
  const p = place && d.places[Number(place[1])];
  if (!p) return "";
  const [of, rest] = [`places.${place[1]}`, place[2]!];
  if (rest === "name" || rest === "price.tz") return `${of}.${rest}`;
  if (rest.startsWith("price.holidays")) return `${of}.price.holidays`;
  const m = /^price\.sheets\.(\d+)(?:\.(.+))?$/.exec(rest);
  const s = m && p.price?.sheets[Number(m[1])];
  if (!s) return "";
  const at = `${of}.price.sheets.${m[1]}`;
  const inside = s.apart ? (m[2] ?? "") : (m[2] ?? "").replace(/^weekend/, "weekday");
  if (inside === "from" || (EXTRAS as readonly string[]).includes(inside)) return `${at}.${inside}`;
  const piece = /^(weekday|weekend)(?:\.(\d+)(?:\.(from|price))?)?$/.exec(inside);
  return piece ? `${at}.${piece[1]}.${piece[2] ?? 0}.${piece[3] ?? "price"}` : `${at}.from`;
}

export interface Step { from: number; to: number; cents: number }
/** A day of a sheet, with everything in the price, from minute 0 to 1440; null while a field can't be read. */
export function dayOf(s: SheetDraft, weekend: boolean): Step[] | null {
  const [added, losses, tax, rebate] = EXTRAS.map((k) => numberIn(s[k]));
  const list = byTime(weekend && s.apart ? s.weekend : s.weekday);
  const prices = list.map((p) => numberIn(p.price));
  if ([added, losses, tax, rebate, ...prices].includes(null) || !list.every((p) => isTime(p.from))) return null;
  return list
    .map((p, i) => ({ from: minutes(p.from), to: list[i + 1] ? minutes(list[i + 1]!.from) : 1440, cents: (prices[i]! + added!) * (1 + losses! / 100) * (1 + tax! / 100 - rebate! / 100) }))
    .filter((p) => p.to > p.from);
}

/** Which sheet counts on a day; -1: none yet. `sheets` are in order. */
export const sheetOn = (sheets: ReadonlyArray<{ from: string }>, day: string) => sheets.findLastIndex((s) => s.from <= day);

/** "7 AM", "7:15 AM"; the end of the day is "12 AM" again. */
export function clock(minute: number): string {
  const [h, m] = [Math.floor(minute / 60) % 24, minute % 60];
  return `${h % 12 || 12}${m ? `:${String(m).padStart(2, "0")}` : ""} ${h < 12 ? "AM" : "PM"}`;
}
/** "14.2 ¢": at most two decimals. */
export const centsText = (c: number) => `${c.toLocaleString("en-US", { maximumFractionDigits: 2 })} ¢`;
