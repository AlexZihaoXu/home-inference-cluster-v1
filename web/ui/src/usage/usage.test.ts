import { expect, test } from "bun:test";
import { dayInText, dayLabel } from "@/lib/time";
import { colourOf, stacked } from "./categories";
import { change, money, percent, short } from "./format";
import { beforeLabel, periodIn, periodQuery, rangeLabel, recentLabel, spanLabels } from "./period";
import { orderIn, orderText, ranked } from "./ranking";

test("short numbers", () => {
  expect([0, 1, 9999, 10_000, 12_949, 999_499, 999_999, 1_234_567, 12_345_678, 2.5e9].map(short)).toEqual(["0", "1", "9,999", "10K", "12.9K", "999K", "1M", "1.23M", "12.3M", "2.5B"]);
  expect([0, 0.0001, 0.01, 0.125, 0.994, 0.999, 1].map(percent)).toEqual(["0%", "<1%", "1%", "13%", ">99%", ">99%", "100%"]);
  expect([0, 0.004, 0.01, 1.839, 999.99, 1234.5, 1_234_567].map(money)).toEqual(["$0.00", "<$0.01", "$0.01", "$1.84", "$999.99", "$1,235", "$1,234,567"]);
});

test("a comparison in words", () => {
  const say = (a: number, b: number) => change(a, b).text;
  expect([say(100, 100), say(1004, 1000), say(112, 100), say(299, 100), say(350, 100), say(5000, 100), say(88, 100), say(1, 1000)]).toEqual([
    "about the same as", "about the same as", "12% more than", "199% more than", "3.5 times as much as", "50 times as much as", "12% less than", "100% less than",
  ]);
  expect([change(2, 1).direction, change(1, 2).direction, change(1, 1).direction]).toEqual(["up", "down", null]);
  expect(beforeLabel({ kind: "7d" }, { days: 7 })).toBe("the 7 days before");
  expect(beforeLabel({ kind: "custom", from: "2026-01-01", to: "2026-01-01" }, { days: 1 })).toBe("the day before");
});

test("the period in the address", () => {
  const read = (s: string) => periodIn(new URLSearchParams(s));
  expect(read("period=7d&x=1")).toEqual({ kind: "7d" });
  expect(read("period=custom&from=2026-12-01&to=2026-12-05")).toEqual({ kind: "custom", from: "2026-12-01", to: "2026-12-05" });
  for (const s of ["", "period=2d", "period=custom", "period=custom&from=2026-12-05&to=2026-12-01", "period=custom&from=x&to=2026-12-01"]) expect(read(s)).toBeNull();
  expect(read(new URLSearchParams(periodQuery({ kind: "custom", from: "2026-12-01", to: "2026-12-05" })).toString())).toEqual({ kind: "custom", from: "2026-12-01", to: "2026-12-05" });
});

test("ranges of days", () => {
  const now = new Date(2026, 11, 22);
  const r = (a: string, b: string) => rangeLabel(a, b, now);
  expect(r("2026-12-22", "2026-12-22")).toBe("Dec 22");
  expect(r("2026-12-16", "2026-12-22")).toBe("Dec 16 – 22");
  expect(r("2026-11-23", "2026-12-22")).toBe("Nov 23 – Dec 22");
  expect(r("2025-11-23", "2026-12-22")).toBe("Nov 23, 2025 – Dec 22, 2026");
  expect(r("2025-11-01", "2025-11-05")).toBe("Nov 1 – 5, 2025");
  // In the menu, where they always end today, they stay short in a new year too.
  expect([recentLabel("2026-12-27", "2027-01-02"), recentLabel("2026-12-04", "2027-01-02"), recentLabel("2027-01-01", "2027-01-02"), recentLabel("2027-01-02", "2027-01-02")]).toEqual(["Dec 27 – Jan 2", "Dec 4 – Jan 2", "Jan 1 – 2", "Jan 2"]);
});

test("columns are named in the report's time zone", () => {
  const now = new Date("2026-12-22T19:00:00Z");
  const l = (a: string, b: string, u: "hour" | "day" | "week" | "month") => spanLabels({ start: Date.parse(a), end: Date.parse(b) }, u, "America/Toronto", now);
  const plain = (x: { axis: string; full: string }) => [x.axis, x.full].map((s) => s.replace(/\u202f/g, " "));
  expect(plain(l("2026-12-22T05:00:00Z", "2026-12-22T06:00:00Z", "hour"))).toEqual(["12 AM", "Dec 22, 12 AM – 1 AM"]);
  expect(plain(l("2026-12-22T05:00:00Z", "2026-12-23T05:00:00Z", "day"))).toEqual(["Dec 22", "Tue, Dec 22"]);
  expect(plain(l("2026-12-14T05:00:00Z", "2026-12-21T05:00:00Z", "week"))).toEqual(["Dec 14", "Dec 14 – 20"]);
  expect(plain(l("2026-11-30T05:00:00Z", "2026-12-07T05:00:00Z", "week"))).toEqual(["Nov 30", "Nov 30 – Dec 6"]);
  expect(plain(l("2026-01-01T05:00:00Z", "2026-02-01T05:00:00Z", "month"))).toEqual(["Jan 2026", "January 2026"]);
});

test("the ranking: people without use apart, ties by name", () => {
  const p = (name: string, tokens: number, usd: number | null, lastUse: number | null) => ({ name, email: `${name.toLowerCase()}@example.com`, tokens, input: tokens, cached: tokens / name.length, first: tokens ? { ms: 1000 * name.length, n: 1 } : null, value: { usd, unpriced: 0 }, lastUse });
  const all = [p("Cleo", 5, 1, 30), p("Ada", 50, null, 10), p("Zed", 0, null, 99), p("bo", 5, 9, 20), p("Dee", 0, null, null)];
  const names = (o: string | null, q = "") => ranked(all, orderIn(o), q).used.map((x) => x.name).join(" ");
  expect(names(null)).toBe("Ada bo Cleo");
  expect(names("-tokens")).toBe("bo Cleo Ada");
  expect(names("name")).toBe("Ada bo Cleo");
  expect(names("value")).toBe("bo Cleo Ada");
  expect(names("last")).toBe("Cleo bo Ada");
  expect(names("first")).toBe("Cleo Ada bo");
  expect(names("nonsense")).toBe("Ada bo Cleo");
  expect(ranked(all, orderIn("-last")).unused.map((x) => x.name)).toEqual(["Dee", "Zed"]);
  expect(names(null, " CLEO@ex")).toBe("Cleo");
  expect([orderText(orderIn(null)), orderText(orderIn("-tokens")), orderText(orderIn("name"))]).toEqual([undefined, "-tokens", "name"]);
});

test("a category keeps its colour and place, however much it is", () => {
  const key = (id: string) => ({ id: `key:${id}`, kind: "key" as const });
  const [chat, title] = [{ id: "chat", kind: "chat" as const }, { id: "title", kind: "title" as const }];
  const before = [colourOf(key("a")), colourOf(key("b"))];
  expect(stacked([key("b"), title, key("a"), chat]).map((c) => c.id)).toEqual(["chat", "title", "key:a", "key:b"]);
  for (const k of ["c", "d", "e", "f"]) colourOf(key(k));
  expect([colourOf(key("a")), colourOf(key("b"))]).toEqual(before);
  expect(colourOf(key("f"))).toBe(colourOf(key("e"))); // more than there are colours
  expect(new Set([colourOf(chat), colourOf(title), ...["a", "b", "c", "d"].map((k) => colourOf(key(k)))]).size).toBe(6);
});

test("the day of the last use", () => {
  const now = new Date(2026, 11, 22, 15, 0);
  const at = (d: number, h = 9) => new Date(2026, 11, d, h, 5).getTime();
  expect([dayLabel(at(22), now), dayLabel(at(21, 22), now), dayLabel(at(18), now), dayLabel(at(1), now), dayInText(at(22), now)]).toEqual(["Today", "Yesterday", "Friday", "Dec 1", "today"]);
});
