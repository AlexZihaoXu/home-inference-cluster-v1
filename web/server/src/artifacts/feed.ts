// Tells the pages that have the list of artifacts open what changes in it, whoever changed it: a chat, a pi session, another page.

import { Outbox, sse } from "../remote/outbox.ts";
import { Waiting } from "../remote/limits.ts";
import type { ArtifactView } from "./store.ts";

export class ArtifactFeed {
  private readonly open = new Map<string, Set<Outbox>>();
  private readonly waiting = new Waiting();

  private readonly beat = setInterval(() => { for (const pages of this.open.values()) for (const out of pages) out.tick(); }, 5000);

  constructor(private readonly clock: () => number, private readonly get: (userId: string, id: string) => ArtifactView | null) {
    this.beat.unref?.();
  }

  /** A page follows. It gets the whole list first. */
  follow(userId: string, list: ArtifactView[], closed: () => void): Outbox {
    const pages = this.open.get(userId) ?? new Set<Outbox>();
    this.open.set(userId, pages);
    const out: Outbox = new Outbox({
      person: userId, waiting: this.waiting, clock: this.clock,
      closed: () => {
        pages.delete(out);
        if (!pages.size && this.open.get(userId) === pages) this.open.delete(userId);
        closed();
      },
    });
    pages.add(out);
    out.push(sse("list", { artifacts: list }));
    return out;
  }

  changed(userId: string, ids: readonly string[]) {
    const pages = this.open.get(userId);
    if (!pages) return;
    for (const id of ids) {
      const artifact = this.get(userId, id);
      const event = artifact ? sse("artifact", { artifact }) : sse("gone", { id });
      // One that doesn't read any more: it comes back, and gets the whole list.
      for (const out of [...pages]) if (!out.push(event)) out.close();
    }
  }

  shutdown() {
    clearInterval(this.beat);
    for (const pages of [...this.open.values()]) for (const out of [...pages]) out.close();
  }
}
