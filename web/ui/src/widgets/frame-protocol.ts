// The messages between the page and an app's frame (INF-5). The frame runs code the model wrote, so
// everything it sends is checked: only these shapes, only these sizes.

export const MAX_SAVED = 8_000;
/** For a file's page: a budget or a diary is more than an app in an answer needs. */
export const MAX_SAVED_PAGE = 200_000;
export const MAX_ASK = 1_000;

export type FromFrame =
  | { w: "ready" }
  | { w: "loaded" }
  | { w: "height"; h: number }
  | { w: "error"; message: string }
  | { w: "ask"; text: string }
  | { w: "save"; data: Record<string, string> }
  | { w: "pong"; n: number }
  | { w: "escape" };

export function readFrameMessage(v: unknown, maxSaved = MAX_SAVED): FromFrame | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const m = v as Record<string, unknown>;
  switch (m.w) {
    case "ready": case "loaded": case "escape":
      return { w: m.w };
    case "height":
      return typeof m.h === "number" && Number.isFinite(m.h) && m.h >= 0 ? { w: "height", h: Math.min(20_000, Math.ceil(m.h)) } : null;
    case "error":
      return typeof m.message === "string" ? { w: "error", message: m.message.slice(0, 300) } : null;
    case "ask": {
      const text = typeof m.text === "string" ? m.text.trim().slice(0, MAX_ASK) : "";
      return text ? { w: "ask", text } : null;
    }
    case "save": {
      if (typeof m.data !== "object" || m.data === null || Array.isArray(m.data)) return null;
      const data: Record<string, string> = Object.create(null) as Record<string, string>;
      let size = 0;
      for (const [k, x] of Object.entries(m.data).slice(0, 50)) {
        if (typeof x !== "string") return null;
        size += k.length + x.length;
        if (size > maxSaved) return null;
        data[k] = x;
      }
      return { w: "save", data };
    }
    case "pong":
      return typeof m.n === "number" ? { w: "pong", n: m.n } : null;
  }
  return null;
}

/** The app's HTML as it goes in: heights in "vh" would grow with the frame, which grows with them. */
export const prepareHtml = (html: string) => html.replace(/\b(\d+(?:\.\d+)?)[dsl]?vh\b/gi, (_, n: string) => `calc(var(--vh, 6.4px) * ${n})`);

// ---- an app that froze the page ----
// Browsers that run the frame in the page's own process freeze with it. A mark is left while an app
// runs and taken away when it ends normally; one that's still there after a reload means it didn't.

const KEY = "widget-running";
type Marks = Record<string, number>;
const read = (area: Storage): Marks => {
  try {
    const v: unknown = JSON.parse(area.getItem(KEY) ?? "{}");
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Marks) : {};
  } catch {
    return {};
  }
};
const write = (area: Storage, m: Marks) => {
  const now = Date.now();
  const kept = Object.entries(m).filter(([, t]) => typeof t === "number" && now - t < 7 * 86_400_000).slice(-50);
  if (kept.length) area.setItem(KEY, JSON.stringify(Object.fromEntries(kept)));
  else area.removeItem(KEY);
};
const each = (f: (a: Storage) => void) => {
  for (const get of [() => sessionStorage, () => localStorage]) {
    try {
      f(get());
    } catch {
      // storage is blocked
    }
  }
};
/** Run since this page was loaded: it's still here, so they didn't freeze it. */
const ranHere = new Set<string>();
export const markRunning = (id: string) => {
  ranHere.add(id);
  each((a) => write(a, { ...read(a), [id]: Date.now() }));
};
export const markEnded = (id: string) => each((a) => {
  const m = read(a);
  delete m[id];
  write(a, m);
});
/** Whether this app was still running when its page went away. In another tab it may be running right
 * now: there its mark is fresh (it's renewed every second). */
export function wasStuck(id: string): boolean {
  if (ranHere.has(id)) return false;
  let stuck = false;
  try {
    stuck = id in read(sessionStorage) || Date.now() - (read(localStorage)[id] ?? Infinity) > 5_000;
  } catch {
    // storage is blocked
  }
  return stuck;
}
