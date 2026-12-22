import { expect, test } from "bun:test";
import { belongsTo } from "./personal";

class Area {
  m = new Map<string, string>();
  constructor(o: Record<string, string>) {
    this.m = new Map(Object.entries(o));
  }
  get length() {
    return this.m.size;
  }
  key = (i: number) => [...this.m.keys()][i] ?? null;
  getItem = (k: string) => this.m.get(k) ?? null;
  setItem = (k: string, v: string) => void this.m.set(k, v);
  removeItem = (k: string) => void this.m.delete(k);
}
const looks = { appearance: "a", "sidebar-width": "300", "sidebar-open": "1", "panel-width": "500" };
const personal = { "chat-efforts": "[]", widgets: "{}", "file-pages": "{}", answers: "{}", effort: "low", "something-new": "x" };

test("what one person left goes when another signs in or they sign out; the look stays", () => {
  for (const [before, id] of [["ada", "bo"], ["ada", null], [undefined, "bo"]] as const) {
    const local = new Area({ ...looks, ...personal, ...(before ? { account: before } : {}) });
    const session = new Area({ widgets: "{}" });
    expect(belongsTo(id, () => ({ local, session }))).toBe(true);
    expect(Object.fromEntries(local.m)).toEqual({ ...looks, ...(id ? { account: id } : {}) });
    expect(session.length).toBe(0);
  }
});

test("the same person keeps everything; blocked storage is no error", () => {
  const local = new Area({ ...looks, ...personal, account: "ada" });
  expect(belongsTo("ada", () => ({ local, session: new Area({}) }))).toBe(false);
  expect(local.length).toBe(11);
  expect(belongsTo("ada", () => { throw new Error("blocked"); })).toBe(false);
});
