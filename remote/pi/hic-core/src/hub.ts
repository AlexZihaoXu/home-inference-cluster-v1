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
export interface Parts { background?: Background; agents?: Agents; todos?: Todos; artifacts?: Offer; notify?: Offer & { /** A notification for the user that no model asked for. */ tell(c: ExtensionContext, message: string): Promise<void> }; cron?: Cron }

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
export interface HelpersPage extends Page { is(id: unknown): boolean; /** `interrupt`: its step is ended for it. Without a text for what waits there already. */ write(id: unknown, text: string | undefined, interrupt?: boolean): string | undefined }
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
  /** The main agent's turns, for the messages between it and its helpers: one began; one of its answers with the steps in it is done; it's about to hand back, and may be reminded of a reply that it owes; it did. */
  began(): void; turned(e: { toolResults?: readonly { toolName?: unknown }[] }): void; settles(e: never): object | undefined; settled(how: "done" | "failed" | "stopped"): void;
  beside: Beside;
  page: HelpersPage;
}
/** Runs beside the conversation, for scheduled jobs and monitors. Each is a helper that decides itself, at its end, what of it goes back. Only one works at a
 * time, whoever it's for: a branch needs a place on the server as large as the conversation, and there are few. */
export interface Beside {
  /** For whoever has runs, before its own tool: the two tools that a run ends with are there from now on. */
  offer(): void;
  /** Never rejects. */
  run(o: Aside): Promise<Ran>;
  /** As one of pi's tools calls another: whoever judges calls in the main session judges this one too. */
  call(name: string, args: object, signal: AbortSignal): Promise<{ isError: boolean; result: { content?: unknown } }>;
}
/** `label`: what the user reads instead of the task. `prompt`: asked when its turn has come; undefined if there is nothing to do any more. `branch`: it goes on from the conversation as it is, or else it begins
 * fresh. `own`: tools that work differently in it. `begun`: its helper is there. */
export interface Aside { kind: "job" | "monitor"; label: string; prompt: () => string | undefined; branch: boolean; own?: readonly object[]; signal: AbortSignal; begun?: (id: string) => void; clock?: Clock }
/** How one ended. `report`: also why it failed. `merged`: its steps, for a merge. "lost": it was called off, or pi loads its packages again. */
export interface Ran { end: "nothing" | "report" | "merge" | "failed" | "lost"; report: string; note?: string; done?: true; byUser?: true; merged?: { steps: Record<string, any>[]; size: number } }
/** The time, which a test moves itself. */
export interface Clock { now(): number; set(f: () => void, ms: number): unknown; clear(t: unknown): void }
export const CLOCK: Clock = { now: () => Date.now(), set: (f, ms) => { const t = setTimeout(f, ms); t.unref?.(); return t; }, clear: (t) => clearTimeout(t as never) };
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
