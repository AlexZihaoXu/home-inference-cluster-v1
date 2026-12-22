// What the reader has set in a message's widgets (INF-5): values by input name, ticks, open tabs, an app's
// saved data. Kept per message in this browser: localStorage, or sessionStorage for an incognito chat.
// Limited in size; the messages used longest ago go first.

export type Json = string | number | boolean | null | Json[] | { [k: string]: Json };
type Values = Record<string, Json>;
type Store = Record<string, { t: number; v: Values }>;

export const STATE_KEY = "widgets";
export const LIMITS = { message: 16_000, total: 300_000, messages: 200, keys: 200 };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** What was saved, with anything malformed left out. */
export function parseStore(raw: string | null): Store {
  const out: Store = {};
  let v: unknown = null;
  try {
    v = raw ? JSON.parse(raw) : null;
  } catch {
    // cut off, or not ours
  }
  if (isObject(v)) {
    for (const [id, e] of Object.entries(v)) if (isObject(e) && typeof e.t === "number" && isObject(e.v)) out[id] = { t: e.t, v: e.v as Values };
  }
  return out;
}

/** The store as text, within the limits: the newest messages are kept. */
export function packStore(s: Store, limits = LIMITS): string {
  const kept: Store = {};
  let size = 2;
  for (const [id, e] of Object.entries(s).sort((a, b) => b[1].t - a[1].t)) {
    if (Object.keys(kept).length >= limits.messages) break;
    const n = JSON.stringify(e).length + id.length + 4;
    if (n > limits.message || size + n > limits.total) continue;
    kept[id] = e;
    size += n;
  }
  return JSON.stringify(kept);
}

export interface Area {
  getItem(key: string): string | null;
  setItem(key: string, v: string): void;
}

/** One message's values, for useSyncExternalStore. */
export class WidgetState {
  version = 0;
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private values: Values;
  constructor(readonly id: string, private readonly area: Area | null, private readonly key = STATE_KEY, private readonly limits = LIMITS) {
    this.values = Object.assign(Object.create(null) as Values, this.read()[id]?.v);
  }
  private read(): Store {
    try {
      return parseStore(this.area?.getItem(this.key) ?? null);
    } catch {
      return {}; // storage is blocked
    }
  }
  get(key: string): Json | undefined {
    return Object.hasOwn(this.values, key) ? this.values[key] : undefined;
  }
  get empty() {
    return Object.keys(this.values).length === 0;
  }
  /** `undefined` forgets the value. */
  set(key: string, v: Json | undefined) {
    if (v === undefined) delete this.values[key];
    else {
      if (!Object.hasOwn(this.values, key) && Object.keys(this.values).length >= LIMITS.keys) return;
      this.values[key] = v;
    }
    this.version++;
    this.listeners.forEach((l) => l());
    // A drag changes the value many times a second: save when it rests.
    this.timer ??= setTimeout(() => this.save(), 250);
  }
  save() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.area) return;
    try {
      const s = this.read(); // another tab may have saved since
      if (this.empty) delete s[this.id];
      else s[this.id] = { t: Date.now(), v: { ...this.values } };
      this.area.setItem(this.key, packStore(s, this.limits));
    } catch {
      // full or blocked: the values last until the page closes
    }
  }
  /** Whatever isn't saved yet never will be. */
  forget() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
  get unsaved() {
    return this.timer !== null;
  }
  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  };
}

const open = new Map<string, WidgetState>();

/** The person is leaving: nothing of theirs is saved from here on. The page has to be loaded again after it. */
export const forgetWidgets = () => {
  open.forEach((s) => s.forget());
  open.clear();
};

/** The state of a message (the same object for everyone who asks). */
export const widgetState = (messageId: string, incognito: boolean): WidgetState => stateOf(messageId, incognito, STATE_KEY, LIMITS);

/** What a file's page keeps in its localStorage, for the file in all its versions (INF-6). */
export const pageState = (chatId: string, path: string, incognito: boolean): WidgetState =>
  stateOf(`${chatId}/${path}`, incognito, "file-pages", { message: 250_000, total: 1_500_000, messages: 100, keys: 1 });

function stateOf(messageId: string, incognito: boolean, storeKey: string, limits: typeof LIMITS): WidgetState {
  const key = `${storeKey}:${incognito ? "s" : "l"}:${messageId}`;
  let s = open.get(key);
  if (!s) {
    let area: Area | null = null;
    try {
      area = incognito ? sessionStorage : localStorage;
    } catch {
      // storage is blocked
    }
    open.set(key, (s = new WidgetState(messageId, area, storeKey, limits)));
  }
  return s;
}

if (typeof window !== "undefined") {
  // Leaving within the 250 ms.
  window.addEventListener("pagehide", () => open.forEach((s) => s.unsaved && s.save()));
}
