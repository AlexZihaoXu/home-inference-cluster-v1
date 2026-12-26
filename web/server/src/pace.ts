// How fast one reply is written at a node now: the average of the last few seconds, over all replies there.

/** So far back. Long enough that the short pauses between two steps of an agent don't show. */
const WINDOW_MS = 3000;
/** What was counted before weighs about so many tokens at most, so that another language or kind of text soon counts. */
const LEARN_OVER = 5000;

export class Pace {
  private all: { at: number; chars: number; ms: number }[] = [];
  /** What the node counted, and the characters of the same text: a node says its tokens only at the end of each part. */
  private counted = { tokens: 1, chars: 4 };
  constructor(private readonly clock: () => number = () => performance.now()) {}

  /** A piece of a reply came, `ms` after the one before it in the same reply. */
  wrote(chars: number, ms: number) {
    const at = this.clock();
    while (this.all.length > 0 && this.all[0]!.at <= at - WINDOW_MS) this.all.shift();
    this.all.push({ at, chars, ms });
  }

  /** So many tokens these characters were. */
  learn(tokens: number, chars: number) {
    if (!(tokens > 0 && chars > 0)) return;
    const c = this.counted, keep = Math.min(1, LEARN_OVER / c.tokens);
    this.counted = { tokens: c.tokens * keep + tokens, chars: c.chars * keep + chars };
  }

  /** Tokens a second of one reply, without waiting and reading. 0 when nothing was written lately. */
  get perS(): number {
    const from = this.clock() - WINDOW_MS;
    let [chars, ms] = [0, 0];
    for (const p of this.all) if (p.at > from) [chars, ms] = [chars + p.chars, ms + p.ms];
    return ms > 0 ? ((chars * this.counted.tokens) / this.counted.chars / ms) * 1000 : 0;
  }
}
