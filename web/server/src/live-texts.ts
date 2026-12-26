// Texts of a reply's steps that grow while somebody watches: the code of a call while the model writes it, and what its run
// prints. The browsers get only what is new, a few times a second. Here in memory only: neither the events nor the database
// hold them, and they're gone when the step is done.

import type { WireEvent } from "./runs.ts";

export type LivePart = "code" | "output";

/** How much of the beginning two texts share. */
export function shared(a: string, b: string): number {
  const most = Math.min(a.length, b.length);
  if (a.startsWith(b.slice(0, most))) return most;
  let n = 0;
  while (n < most && a.charCodeAt(n) === b.charCodeAt(n)) n++;
  return n;
}

export class LiveTexts {
  private readonly texts = new Map<string, { id: string; part: LivePart; text: string; sent: string }>();
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly tell: (e: WireEvent) => void, private readonly everyMs: number) {}

  /** All of the text so far. The first of it goes out at once, more after `everyMs`. */
  set(id: string, part: LivePart, text: string) {
    const key = `${part} ${id}`;
    const old = this.texts.get(key);
    // (A call that is broken off ends with empty arguments.)
    if (!text || text === old?.text) return;
    if (old) old.text = text;
    else this.texts.set(key, { id, part, text, sent: "" });
    if (!old) this.send();
    else this.timer ??= setTimeout(() => this.send(), this.everyMs);
  }

  /** What hasn't gone out yet. */
  send() {
    this.stop();
    for (const t of this.texts.values()) {
      if (t.sent === t.text) continue;
      const e = event(t, t.sent);
      t.sent = t.text;
      this.tell(e);
    }
  }

  /** As events that start from nothing. */
  events(): WireEvent[] {
    return [...this.texts.values()].map((t) => event(t, ""));
  }

  /** Forgets those of all other calls. */
  keep(which: (id: string) => boolean) {
    for (const [key, t] of this.texts) if (!which(t.id)) this.texts.delete(key);
  }

  clear() {
    this.stop();
    this.texts.clear();
  }

  private stop() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}

/** `d` takes the place of everything after `from`. */
function event(t: { id: string; part: LivePart; text: string }, had: string): WireEvent {
  const from = shared(had, t.text);
  return { seq: 0, type: "live", data: { id: t.id, part: t.part, from, d: t.text.slice(from) } };
}
