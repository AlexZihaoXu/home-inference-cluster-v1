// What pi is told later, of commands and helpers: news that come together are one message, which waits until pi can take it and wakes it.

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import * as look from "./look.ts";
import { allNews } from "./tell.ts";
import { blockView, type Theme } from "./view.ts";
import { awake, mayWake } from "./wake.ts";

/** Our messages in the conversation. (The name is older than this file, and in the sessions that people have.) */
export const NEWS = "hic-background";
export interface Said { said: string[]; ids?: string[]; closed?: true }
/** `said`: the lines for people; `text`: what the model reads. */
export interface Post { id: string; said: string | string[]; text: string }

/** News that come together are one message. */
const TOGETHER = 300;

/** What /reload would lose: the package is loaded again, the process stays. */
interface Box { session: string; posts: Post[] }
const BOX = Symbol.for("hic.mailbox.handover");
const global = globalThis as unknown as { [BOX]?: Box | undefined };

export class Mailbox {
  /** News of commands. They're only put into words when they go, as more may come to them until then. */
  commands: { any: () => boolean; take: () => Post[] } = { any: () => false, take: () => [] };
  private readonly pi: ExtensionAPI;
  /** Whether pi can take a message now. */
  private readonly ready: () => boolean;
  private ctx: ExtensionContext | undefined;
  /** This session is one in which somebody can be told something. */
  private live = false;
  private busy = false;
  private posts: Post[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(pi: ExtensionAPI, ready: () => boolean) {
    this.pi = pi;
    this.ready = ready;
    pi.registerMessageRenderer(NEWS, (m, options, theme) => {
      const said = (m.details as Said | undefined)?.said ?? [], more = options.expanded && typeof m.content === "string" ? m.content.split("\n") : [];
      return blockView([...look.newsBlock(said), ...(more.length > 0 ? [null, ...more.map((l) => (l ? look.dim(l) : null))] : [])], theme as unknown as Theme) as never;
    });
  }

  /** Before the parts, and `close` after them. */
  begin(c: ExtensionContext, reason: string): void {
    const box = global[BOX];
    global[BOX] = undefined;
    this.ctx = c;
    this.live = c.mode === "tui" || c.mode === "rpc";
    if (box && reason === "reload" && box.session === c.sessionManager.getSessionId()) { this.posts = box.posts; this.soon(); }
  }
  close(reason: string): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (reason === "reload" && this.ctx) global[BOX] = { session: this.ctx.sessionManager.getSessionId(), posts: this.posts };
    this.live = false;
    this.ctx = undefined;
  }

  working(on: boolean, aborted = false): void {
    this.busy = on;
    if (on) awake(this.ctx);
    // Who has just stopped pi doesn't want it to begin again at once.
    if (!on && aborted) this.send(false); else if (!on) this.soon();
  }
  /** Between two answers of the model: a message from now is what it reads next. */
  turn(aborted: boolean): void { if (!aborted) this.send(); }

  /** A helper is over. */
  post(p: Post): void { this.posts.push(p); this.soon(); }
  /** Not later for what comes meanwhile: one that writes all the time would never be heard. */
  soon(ms = TOGETHER): void {
    if (!this.any || this.busy || !this.live) return;
    this.timer ??= setTimeout(() => { this.timer = undefined; if (this.busy) return; if (this.ready()) this.send(); else this.soon(); }, ms);
  }
  private get any(): boolean { return this.posts.length > 0 || this.commands.any(); }
  private send(wake = true): void {
    if (!this.any || !this.live) return;
    const commands = this.commands.take(), helpers = this.posts.splice(0), all = [...commands, ...helpers];
    if (all.length === 0) return;
    this.pi.sendMessage({
      customType: NEWS, display: true, details: { said: all.flatMap((p) => p.said), ids: all.map((p) => p.id) } satisfies Said, content: allNews(all.map((p) => p.text), commands.length > 0, helpers.length > 0),
    }, wake && mayWake(this.ctx) ? { triggerTurn: true, deliverAs: "steer" } : { triggerTurn: false });
  }
}
