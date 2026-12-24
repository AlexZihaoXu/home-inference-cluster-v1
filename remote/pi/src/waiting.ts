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
  /** pi can take them again. Asked before each one, as the first can take a while. */
  release(): void { while (this.all.length > 0) { if (!this.allowed()) { this.drop(); return; } this.deliver(this.all.shift()!); } }
}
