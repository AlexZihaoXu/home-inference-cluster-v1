// How much one computer may send and one page may leave unread. Everyone shares the server's memory and its one thread, so a
// session gone wild costs its owner that session and nobody else anything.

const KB = 1024;
const MB = 1024 * KB;

/** One message of pi's. A larger one is refused, a much larger one isn't even read (index.ts takes this to Bun). */
export const MAX_MESSAGE = 256 * KB;
export const MAX_FRAME = MAX_MESSAGE + 64 * KB;
/** All parts of one snapshot. (With some room: pi may count without the frames around its items.) */
export const MAX_SNAPSHOT = 3 * MB + 256 * KB;
/** Live sessions one person can have. */
export const MAX_LIVE = 10;
/** Connections that haven't said who they are, from one address and from all. Over the first a new one is refused, over the second
 * the oldest goes: whoever is really a pi says so at once. */
export const MAX_NEW = { address: 20, all: 200 };
/** Pages that look at what a command of one session writes, at the steps of a helper, or at a file of it. The package takes 8 of each. */
export const MAX_LOOKS = 8;
/** Pages that follow a tree of folders, of one session; the open folders of each, and their paths together. The package takes as many. */
export const MAX_TREES = 4;
export const OPEN = { folders: 200, chars: 100_000 };
/** Helpers of one session, and of one of them the newest steps and texts. */
export const HELPERS = { list: 50, items: 100 };
/** Scheduled jobs of a session that a page is told of. */
export const JOBS = 50;
/** The tree of a workflow: its branches and helpers, how deep they go, and all of it together. */
export const TREE = { nodes: 600, levels: 20, bytes: 180 * KB };
/** Searches for files that one session does at a time: over it, the oldest is called off. And what one can find. */
export const MAX_FINDS = 3;
export const MAX_HITS = 100;
/** Characters of what is searched for. */
export const MAX_WORDS = 200;
/** Commands on their way to one session. */
export const MAX_COMMANDS = 20;
/** Characters of a message for pi, or of a written answer. */
export const MAX_SEND = 64_000;
/** Files that go along with a message for pi: how many, all of one message together, and on their way at once for one person and for
 * all. (The server has 1 GiB, and while a message comes in there are two of each byte.) */
export const FILES = { count: 20, message: 30 * MB, person: 64 * MB, all: 128 * MB };

/** A picture on its way from pi to a page, which counts with the files above. */
export const MAX_PICTURE = 20 * MB;

const RATE = { bytes: MB, messages: 100 };
const BURST = { bytes: 4 * MB, messages: 500 };

/** What a connection may send: so much at once, then so much a second. */
export class Meter {
  private left = { ...BURST };
  private at: number;
  constructor(private readonly clock: () => number) {
    this.at = clock();
  }

  /** False: that was too much. */
  take(bytes: number): boolean {
    const now = this.clock();
    const s = (now - this.at) / 1000;
    this.at = now;
    for (const k of ["bytes", "messages"] as const) if (this.left[k] < BURST[k]) this.left[k] = Math.min(BURST[k], this.left[k] + s * RATE[k]);
    this.left.bytes -= bytes;
    this.left.messages--;
    return this.left.bytes >= 0 && this.left.messages >= 0;
  }

  /** A snapshot was asked for: it doesn't count. */
  allowSnapshot() {
    this.left.bytes += MAX_SNAPSHOT;
    this.left.messages += 100;
  }
}

/** Bytes waiting for pages to read them. A page that is over gets nothing more until it has read, then a new snapshot. */
const WAITING = { page: 4 * MB, person: 16 * MB, all: 64 * MB };

export class Waiting {
  private readonly people = new Map<string, number>();
  all = 0;

  /** False: no room for that. `page`: what this page has waiting already. */
  add(person: string, page: number, bytes: number): boolean {
    const theirs = this.people.get(person) ?? 0;
    if (page + bytes > WAITING.page || theirs + bytes > WAITING.person || this.all + bytes > WAITING.all) return false;
    this.people.set(person, theirs + bytes);
    this.all += bytes;
    return true;
  }

  remove(person: string, bytes: number) {
    const left = (this.people.get(person) ?? 0) - bytes;
    if (left > 0) this.people.set(person, left);
    else this.people.delete(person);
    this.all -= bytes;
  }
}
