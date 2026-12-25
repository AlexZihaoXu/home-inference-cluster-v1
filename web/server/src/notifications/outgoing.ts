// Brings messages to the services of the browsers' makers, a few at a time. Whoever hands one over doesn't have to wait for it.

/** At the same time, and waiting for their turn. Over that they're dropped: a notification that comes late is worth little. */
const AT_ONCE = 8;
const MAX_WAITING = 200;
const TIME_MS = 10_000;

/** `gone`: this browser doesn't take any more. */
export type Went = "ok" | "gone" | "failed";
export type PushFetch = (url: string, init: RequestInit) => Promise<Response>;

export class Outgoing {
  private running = 0;
  private readonly waiting: Array<() => void> = [];
  private readonly ending = new AbortController();

  constructor(private readonly fetch: PushFetch) {}

  /** Never throws. `make`: only when it's its turn. */
  async send(make: () => { url: string; headers: Record<string, string>; body: Buffer<ArrayBuffer> }): Promise<Went> {
    if (this.running >= AT_ONCE) {
      if (this.waiting.length >= MAX_WAITING) return "failed";
      await new Promise<void>((go) => this.waiting.push(go));
    } else this.running++;
    let host = "";
    try {
      if (this.ending.signal.aborted) return "failed";
      const { url, headers, body } = make();
      host = new URL(url).host;
      // Never to where an answer points: only the services that we know are called (web-push.ts).
      const res = await this.fetch(url, { method: "POST", headers, body, redirect: "manual", signal: AbortSignal.any([this.ending.signal, AbortSignal.timeout(TIME_MS)]) });
      void res.body?.cancel().catch(() => {});
      if (res.status === 404 || res.status === 410) return "gone";
      if (res.status >= 200 && res.status < 300) return "ok";
      console.warn(`notifications: ${host} answered ${res.status}`);
    } catch (err) {
      if (!this.ending.signal.aborted) console.warn(`notifications: ${host || "one"} couldn't be sent: ${(err as Error).name}`);
    } finally {
      // Its place goes to the next one.
      const next = this.waiting.shift();
      if (next) next();
      else this.running--;
    }
    return "failed";
  }

  get stopped(): boolean {
    return this.ending.signal.aborted;
  }

  shutdown() {
    this.ending.abort();
  }
}
