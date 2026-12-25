// How the server is doing, for pi's line below the editor. While the session is shared, HIC says it over that connection. Else this one asks for it: a stream that only
// brings these numbers, open as long as one of HIC's models is chosen (docs/remote-sessions.md, "How the server is doing"). Nothing about it is ever an error for
// people: without numbers nothing is shown.

import { loadOf, type Load } from "./protocol.ts";

export interface LoadOptions {
  /** The server and the key for it; undefined: there is none (now). */
  access: () => Promise<{ address: string; key: string } | undefined>;
  /** `load` is another one. */
  changed: () => void;
  fetch?: typeof fetch;
  /** For tests. */
  times?: Partial<Times>;
}
interface Times { /** Before it's tried again: at first, and at most. */ pause: number; most: number; /** Without a word for so long the connection is dead: the server says something every 20 s. */ quiet: number; /** Numbers whose connection is gone are shown for so long. */ hold: number }
const TIMES: Times = { pause: 1000, most: 60_000, quiet: 45_000, hold: 5000 };
/** An event is far shorter. */
const LONGEST = 16_000;

export class ServerLoad {
  load: Load | undefined;
  private wanted = false;
  /** The server doesn't know this: it's an older one. */
  private old = false;
  /** A key that it doesn't take. */
  private refused = "";
  private stream: AbortController | undefined;
  private again: ReturnType<typeof setTimeout> | undefined;
  private held: ReturnType<typeof setTimeout> | undefined;
  private pause: number;
  private readonly o: LoadOptions;
  private readonly t: Times;
  constructor(o: LoadOptions) { this.o = o; this.t = { ...TIMES, ...o.times }; this.pause = this.t.pause; }

  /** `ours`: one of HIC's models is chosen. `shared`: what is known over the connection of a shared session. */
  update(ours: boolean, shared: Load | undefined): void {
    if (!ours) { this.end(); return; }
    if (shared) { this.close(); this.put(shared); return; }
    if (this.wanted) return;
    // It may be known in a moment again, by this or by the shared session.
    this.wanted = true;
    this.hold();
    this.pause = this.t.pause;
    void this.open();
  }
  /** Nothing is shown and nothing is open. */
  end(): void { this.close(); this.put(undefined); }

  private put(l: Load | undefined): void {
    clearTimeout(this.held);
    this.held = undefined;
    if (JSON.stringify(l) === JSON.stringify(this.load)) return;
    this.load = l;
    this.o.changed();
  }
  private hold(): void {
    if (!this.load || this.held) return;
    this.held = setTimeout(() => this.put(undefined), this.t.hold);
    this.held.unref?.();
  }
  private close(): void {
    this.wanted = false;
    clearTimeout(this.again);
    this.stream?.abort();
    this.stream = undefined;
  }

  private async open(): Promise<void> {
    const mine = this.stream = new AbortController();
    if (!this.old) try { await this.follow(mine); } catch { /* tried again */ }
    if (this.stream !== mine) return;
    mine.abort();
    this.hold();
    if (this.old) return;
    // (Not all at the same moment, when the server was away.)
    this.again = setTimeout(() => void this.open(), this.pause * (0.75 + Math.random() / 2));
    this.again.unref?.();
    this.pause = Math.min(this.t.most, this.pause * 2);
  }

  private async follow(mine: AbortController): Promise<void> {
    const a = await this.o.access();
    if (!a || a.key === this.refused || mine.signal.aborted) return;
    let quiet: ReturnType<typeof setTimeout> | undefined;
    const heard = () => { clearTimeout(quiet); quiet = setTimeout(() => mine.abort(), this.t.quiet); quiet.unref?.(); };
    heard();
    try {
      // The key only goes to this server, wherever it sends us.
      const r = await (this.o.fetch ?? fetch)(`${a.address}/v1/remote/load`, { headers: { authorization: `Bearer ${a.key}`, accept: "text/event-stream" }, redirect: "error", signal: mine.signal });
      if (!r.ok || !r.body || !/^text\/event-stream/.test(r.headers.get("content-type") ?? "")) {
        if (r.status === 404 || r.status === 405 || r.ok) this.old = true;
        if (r.status === 401 || r.status === 403) this.refused = a.key;
        void r.body?.cancel().catch(() => {});
        return;
      }
      const reader = r.body.getReader(), text = new TextDecoder();
      let rest = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done || this.stream !== mine) return;
        heard();
        const events = (rest + text.decode(value, { stream: true })).split("\n\n");
        rest = events.pop()!;
        if (rest.length > LONGEST) return;
        for (const e of events) {
          const data = /^event: server\ndata: (.*)$/m.exec(e)?.[1];
          if (data === undefined) continue;
          this.put(loadOf(JSON.parse(data) as Record<string, unknown>));
          this.pause = this.t.pause;
        }
      }
    } finally { clearTimeout(quiet); }
  }
}
