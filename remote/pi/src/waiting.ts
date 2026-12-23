// Messages from HIC that pi can't take right now, as it makes room in its context. They're only given to it if replies are still
// allowed when it's done: whoever turned them off, or stopped sharing, meant these too.

export class Waiting {
  private readonly texts: string[] = [];
  private readonly most: number;
  private readonly deliver: (text: string) => void;
  private readonly allowed: () => boolean;
  constructor(deliver: (text: string) => void, allowed: () => boolean, most = 20) { this.deliver = deliver; this.allowed = allowed; this.most = most; }

  /** False: there are too many already. */
  add(text: string): boolean { return this.texts.length < this.most && this.texts.push(text) > 0; }
  drop(): void { this.texts.length = 0; }
  /** pi can take them again. Asked before each one, as the first can take a while. */
  release(): void { while (this.texts.length > 0) { if (!this.allowed()) { this.drop(); return; } this.deliver(this.texts.shift()!); } }
}
