// How the packages find each other, and what they know of each other. pi loads each one with its own copy of all modules and in an order that isn't
// certain, so they share only objects that are handed over on pi's own bus: the base says `hic:base` when it loads and a part `hic:part`, and
// whoever comes first hears the other.

import { readFileSync } from "node:fs";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Access } from "./ask.ts";
import type { Computer } from "./computer.ts";
import type { Mailbox } from "./mailbox.ts";
import type { Said, Todo } from "./protocol.ts";
import type { Shown } from "./ps.ts";
import type { Runs } from "./runs.ts";

/** What the base hands to a part. */
export interface Base {
  /** Only a part of the same version works with it. */
  v: string;
  parts: Parts;
  computer: Computer; agentDir: string; mail: Mailbox; runs: Runs;
  /** The provider that is HIC. */
  ours: () => string | undefined;
  /** HIC's address and the user's key, if this pi has them; and the key once it's used, to hide it. */
  access: (c: ExtensionContext) => Promise<Access | undefined>; secrets: () => readonly string[];
  /** To HIC's pages, whether one has the session open, and the item there of a step, by pi's id of the call. */
  say: (m: Said) => void; open: () => boolean; itemOf: (call: string) => string | undefined;
  /** What runs is different; or the to-do list. */
  ran: () => void; listed: () => void;
  /** A part is there. */
  joined: () => void;
  /** Asks pi what its prompt is made of, which a helper needs, if no turn has said it yet. */
  prompt: () => Promise<void>;
}

/** The parts that are there. The base calls them at pi's events, so that the order is always the same. */
export interface Parts { background?: Background; agents?: Agents; todos?: Todos; artifacts?: Offer; notify?: Offer; cron?: Cron }

/** What goes on beside the conversation. */
export interface Runner {
  begin(c: ExtensionContext, reason: string): void;
  close(reason: string): Promise<void>;
  /** The user wrote something while pi works. */
  wrote(): void;
  stopAll(): Promise<void>;
  /** How many the status line counts. */
  count(): number;
  /** For /ps, the newest last. */
  list(): Shown[];
  /** By the model: what it's told of it. Undefined: none of these has such an id. */
  stop(id: string): Promise<object | string> | undefined;
  page: Page;
}
/** The same for HIC's pages: which there are, and what one does while somebody looks at it (`to`: who). The strings say why not. */
export interface Page {
  readonly running: number;
  tell(): void;
  look(to: string, id: unknown): void; unlook(to: string): void;
  /** What was sent got lost on the way. */
  again(): void;
  close(): void;
  end(id: unknown): Promise<string | undefined>;
}
export interface HelpersPage extends Page { is(id: unknown): boolean; write(id: unknown, text: string): string | undefined }
export interface Background extends Runner { called(id: string, by: string | undefined): void }
export interface Agents extends Runner {
  /** This pi has them: another package may have a tool of the same name. */
  readonly on: boolean;
  /** Some work, or wait for their turn. */
  readonly busy: boolean;
  prompted(options: unknown): void;
  /** Whether `prompted` was called. */
  readonly knows: boolean;
  /** More may work at once than before. */
  more(): void;
  /** A helper for another part. It waits for its turn among all others, and nobody is told when it's over. */
  work(w: Work, c: ExtensionContext): Promise<Working>;
  wait(h: Working): Promise<void>;
  page: HelpersPage;
}
/** `label`: what the user reads instead of the task. `branch`: it goes on from the conversation as it is, and is told this first; without it, it begins fresh. `own`: tools that work differently in it, or that only it
 * has. `more`: each time it has said all that it wanted to, what it's told then. `given`: what counts as its answer instead of its last words. */
export interface Work { prompt: string; label: string; branch?: string | undefined; own: readonly object[]; more: () => string | undefined; given: () => string | undefined; signal: AbortSignal }
export interface Working { readonly id: string; readonly state: string; readonly answer?: string; readonly error?: string; readonly memory?: { getEntries(): unknown[] }; /** So many entries of its memory are the conversation, with what it was told first. */ readonly shared?: number }
/** Scheduled jobs. A run is one of the helpers, and counts there. */
export interface Cron extends Runner {
  readonly on: boolean;
  is(id: unknown): boolean;
}
export interface Todos {
  readonly list: readonly Todo[];
  /** `fresh`: a session begins, and else pi went to another place of it. */
  begin(c: ExtensionContext, fresh: boolean): void;
  prompted(): void; shortened(): void;
  turn(e: never): object | undefined; settles(e: never): object | undefined;
}
/** Tools that are there once there's a key. */
export interface Offer { begin(c: ExtensionContext): Promise<void> }

/** The version of the package that a module is in. */
export const versionOf = (module: string): string => (JSON.parse(readFileSync(new URL("../package.json", module), "utf8")) as { version: string }).version;

/** For the base, once all of it is there. */
export function gather(pi: ExtensionAPI, base: Base): void {
  pi.events.on("hic:part", (meet) => (meet as (b: Base) => void)(base));
  pi.events.emit("hic:base", base);
}
/** For a part: `make` is called when there is a base of its version. Gives back whether there was one. */
export function joinHic<K extends keyof Parts>(pi: ExtensionAPI, name: K, v: string, make: (base: Base) => NonNullable<Parts[K]>): () => boolean {
  let found = false;
  const meet = (base: Base) => {
    if (found || base.v !== v) return;
    base.parts[name] = make(base);
    found = true;
    base.joined();
  };
  pi.events.on("hic:base", (base) => meet(base as Base));
  pi.events.emit("hic:part", meet);
  return () => found;
}
