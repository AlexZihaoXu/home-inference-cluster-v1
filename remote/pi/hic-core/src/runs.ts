// All that runs beside the conversation, whichever parts it's from: how many in the status line, the tool that ends one, and what HIC's pages ask for.

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Page, Parts, Runner } from "./hub.ts";
import { running } from "./look.ts";
import type { Said } from "./protocol.ts";
import { nothingToStop, stopTool } from "./tell.ts";

export class Runs {
  private readonly pi: ExtensionAPI;
  private readonly parts: Parts;
  private readonly say: (m: Said) => void;
  private stops = false;
  ctx: ExtensionContext | undefined;
  /** /ps is open. */
  redraw: (() => void) | undefined;
  constructor(pi: ExtensionAPI, parts: Parts, say: (m: Said) => void) { this.pi = pi; this.parts = parts; this.say = say; }

  get all(): Runner[] { return [this.parts.background, this.parts.agents, this.parts.cron].filter((r) => r !== undefined); }

  /** How many are at work, in the status line. */
  count(): void {
    try {
      const n = this.all.reduce((sum, r) => sum + r.count(), 0), theme = this.ctx?.ui.theme as unknown as { fg(c: string, t: string): string } | undefined;
      this.ctx?.ui.setStatus("hic-background", n > 0 && theme ? running(n).map((p) => theme.fg(p.role, p.text)).join("") : undefined);
      this.redraw?.();
    } catch { /* only the status line */ }
  }

  /** For whoever has something that can be stopped, at the place among its tools where it belongs. */
  offerStop(): void {
    if (this.stops) return;
    this.stops = true;
    const { background, agents } = this.parts;
    this.pi.registerTool({
      ...stopTool(background !== undefined, agents !== undefined),
      prepareArguments: (a: unknown) => { const r = (a !== null && typeof a === "object" ? a : {}) as Record<string, unknown>; return r.id === undefined && r.task_id !== undefined ? { id: String(r.task_id) } : a; },
      execute: async (_id: string, { id }: { id: string }) => {
        const { cron } = this.parts, said = await (cron?.stop(id) ?? agents?.stop(id) ?? background?.stop(id));
        if (said === undefined) throw new Error(nothingToStop(id));
        return typeof said === "string" ? { content: [{ type: "text", text: said }], details: undefined } : said;
      },
    } as never);
  }

  // ---- HIC's pages ----

  private page(id: unknown): Page | undefined { const { agents, background, cron } = this.parts; return cron?.is(id) ? cron.page : agents?.page.is(id) ? agents.page : background?.page; }
  get running(): number { return this.all.reduce((sum, r) => sum + r.page.running, 0); }
  /** What a page can ask for. */
  get can(): string[] { return [...(this.parts.background ? ["programs"] : []), ...(this.parts.agents?.on ? ["agents", "steer", "ready"] : []), ...(this.parts.cron?.on ? ["jobs"] : [])]; }
  /** All of it, to a page that has just come. */
  tell(): void { this.parts.background?.page.tell(); if (this.parts.agents?.on) this.parts.agents.page.tell(); if (this.parts.cron?.on) this.parts.cron.page.tell(); }
  look(to: string, id: unknown): void { const p = this.page(id); if (p) p.look(to, id); else this.say({ t: "out", to, gone: true }); }
  unlook(to: string): void { for (const r of this.all) r.page.unlook(to); }
  again(): void { for (const r of this.all) r.page.again(); }
  close(): void { for (const r of this.all) r.page.close(); }
  async end(id: unknown): Promise<string | undefined> { const p = this.page(id); return p ? p.end(id) : "unknown"; }
  /** Only a helper can be told something. */
  write(id: unknown, text: string | undefined, interrupt = false): string | undefined { const p = this.parts.agents?.page; return p?.is(id) ? p.write(id, text, interrupt) : "unknown"; }
}
