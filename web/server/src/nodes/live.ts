// Follows what a node says from moment to moment: power, temperatures and slots in use (docs/node-api.md, GET /v1/node/live).
// It's opened after a check that found the node well, and once more soon after a stream that worked has ended. While there is
// none, `on` is false and the meter asks as it does with a node that has no such stream.

type Json = Record<string, any>;

export interface LiveTimes {
  /** A stream that says nothing for so long is dead: a node says something every 4 s at least. */
  liveSilentMs?: number;
  /** How soon a stream that worked is opened again. */
  liveAgainMs?: number;
}
const SILENT_MS = 12_000;
const AGAIN_MS = 1000;
/** An event is far shorter. */
const LONGEST = 16_000;

export class LiveStream {
  private open: AbortController | null = null;
  private again: ReturnType<typeof setTimeout> | undefined;
  private wanted = false;
  /** Its readings come. */
  on = false;

  /** `heard`: a reading; false: there's nothing in it. */
  constructor(private readonly d: { open: (signal: AbortSignal) => Promise<Response>; heard: (reading: Json) => boolean; times?: LiveTimes }) {}

  /** The node has such a stream and answers. */
  start() {
    this.wanted = true;
    if (!this.open && !this.again) void this.follow();
  }

  stop() {
    this.wanted = this.on = false;
    clearTimeout(this.again);
    this.again = undefined;
    this.open?.abort();
    this.open = null;
  }

  private async follow() {
    const mine = (this.open = new AbortController());
    let silent: ReturnType<typeof setTimeout> | undefined;
    const alive = () => {
      clearTimeout(silent);
      silent = setTimeout(() => mine.abort(), this.d.times?.liveSilentMs ?? SILENT_MS);
      silent.unref?.();
    };
    let worked = false;
    alive();
    try {
      const res = await this.d.open(mine.signal);
      const text = new TextDecoder();
      let rest = "";
      for await (const part of res.body as unknown as AsyncIterable<Uint8Array>) {
        if (this.open !== mine) break;
        const events = (rest + text.decode(part, { stream: true })).split("\n\n");
        rest = events.pop()!;
        if (rest.length > LONGEST) break;
        for (const e of events) {
          const data = /^event: live\ndata: (.*)$/m.exec(e)?.[1];
          if (data === undefined) continue;
          alive();
          worked = this.on = this.d.heard(JSON.parse(data) as Json);
        }
      }
    } catch {
      // The next check says what is wrong with the node.
    }
    clearTimeout(silent);
    mine.abort();
    if (this.open !== mine) return;
    this.open = null;
    this.on = false;
    if (!worked || !this.wanted) return;
    this.again = setTimeout(() => {
      this.again = undefined;
      this.start();
    }, this.d.times?.liveAgainMs ?? AGAIN_MS);
    this.again.unref?.();
  }
}
