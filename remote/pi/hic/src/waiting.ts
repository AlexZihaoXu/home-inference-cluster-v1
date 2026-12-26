// Messages from HIC that pi can't take right now, as it makes room in its context. They're only given to it if replies are still
// allowed when it's done: whoever turned them off, or stopped sharing, meant these too.

export class Waiting<T = string> {
  private readonly all: T[] = [];
  private readonly most: number;
  private readonly deliver: (m: T) => void;
  private readonly allowed: () => boolean;
  constructor(deliver: (m: T) => void, allowed: () => boolean, most = 20) { this.deliver = deliver; this.allowed = allowed; this.most = most; }

  /** False: there are too many already. */
  add(m: T): boolean { return this.all.length < this.most && this.all.push(m) > 0; }
  drop(): void { this.all.length = 0; }
  waits(): T[] { return [...this.all]; }
  /** pi can take them again. Asked before each one, as the first can take a while. */
  release(): void { while (this.all.length > 0) { if (!this.allowed()) { this.drop(); return; } this.deliver(this.all.shift()!); } }
}

/** A skill as it stands in `input`, with what was typed after its name. */
function written(input: string, text: string, skill: string): string {
  const at = input.indexOf(`<skill name="${skill}"`), end = at < 0 ? -1 : input.indexOf("</skill>", at);
  if (end < 0) return "";
  const rest = text.replace(/^\S+\s*/, "");
  return input.slice(at, end) + "</skill>" + (rest && `\n\n${rest}`);
}
/** Stopping pi puts all that waited into the input on its screen, with empty lines between. This is that input without `ours`, which are sent again. pi has
 * written out a `skill` by then; what it made of a prompt template nobody knows, so that stays. */
export function without(input: string, ours: readonly { text: string; skill?: string }[]): string {
  for (const { text, skill } of ours) {
    const o = skill === undefined ? text : written(input, text, skill);
    for (let i = o ? input.indexOf(o) : -1; i >= 0; i = input.indexOf(o, i + 1)) {
      const end = i + o.length, first = i === 0, last = end === input.length;
      // Only a whole one: the same words may be in what somebody types there.
      if (!(first || input.startsWith("\n\n", i - 2)) || !(last || input.startsWith("\n\n", end))) continue;
      input = last ? input.slice(0, first ? 0 : i - 2) : input.slice(0, i) + input.slice(end + 2);
      break;
    }
  }
  return input;
}
