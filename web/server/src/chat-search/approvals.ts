// Whether the model may look into someone's other chats. Only a permit opens them (finder.ts), a permit is only made here, and
// only for one of two reasons: the person clicked Allow on the card of this very call, or they allowed it for this chat earlier.
// Both come through the chat's own route, which only its owner can use (routes.ts); nothing that the model writes gets here.

import type { Database } from "bun:sqlite";
import { newId } from "../db.ts";

/** So long a question waits. A reply that waits also holds up an update of the server. */
export const ASK_MS = 10 * 60_000;

/** What the model wants to do: exactly this is shown, and exactly this is done. */
export type Wish = { way: "search"; query: string } | { way: "open"; chat: string; from: number };
export type Answer = "once" | "chat" | "deny";
export const ANSWERS: readonly Answer[] = ["once", "chat", "deny"];

export interface Permit {
  readonly person: string;
  /** The chat that asks. */
  readonly chat: string;
  readonly wish: Wish;
  /** This call only, or all in this chat. */
  readonly by: "once" | "chat";
}
/** Those that weren't used yet. */
const open = new WeakSet<Permit>();

/** Uses a permit up. Throws for one that was used, or that wasn't made here. */
export function redeem(p: Permit) {
  if (!open.delete(p)) throw new Error("not allowed");
}

/** A card's question, as the page gets it. */
export interface Question {
  id: string;
  way: Wish["way"];
  /** search: the words. */
  query?: string;
  /** open: the chat's title. */
  title?: string;
  /** open: from this message on. */
  from?: number;
}

export class Approvals {
  /** By chat: a reply runs its tools one after the other, and a chat has one reply at a time. */
  private readonly waiting = new Map<string, { id: string; settle: (a: Answer | null) => void; drop: () => void }>();

  constructor(private readonly db: Database, private readonly askMs = ASK_MS) {}

  /**
   * A permit, or why there is none: "denied", or "unanswered" when nobody answered in time. Throws when the reply is stopped.
   * `title`: of the chat to open. `ask`: shows the card.
   */
  async permit(person: string, chat: string, wish: Wish, title: string | undefined, signal: AbortSignal | undefined, ask: (q: Question) => void): Promise<Permit | "denied" | "unanswered"> {
    signal?.throwIfAborted();
    const issue = (by: Permit["by"]): Permit => {
      const p: Permit = Object.freeze({ person, chat, wish: Object.freeze({ ...wish }), by });
      open.add(p);
      return p;
    };
    if (this.standing(person, chat)) return issue("chat");
    const id = newId();
    const answer = await new Promise<Answer | null>((resolve, reject) => {
      const over = () => {
        clearTimeout(late);
        signal?.removeEventListener("abort", stopped);
        if (this.waiting.get(chat)?.id === id) this.waiting.delete(chat);
      };
      const stopped = () => (over(), reject(new Error("Operation aborted")));
      const settle = (a: Answer | null) => (over(), resolve(a));
      const late = setTimeout(() => settle(null), this.askMs);
      signal?.addEventListener("abort", stopped, { once: true });
      this.waiting.set(chat, { id, settle, drop: over });
      ask({ id, way: wish.way, ...(wish.way === "search" ? { query: wish.query } : { title: title ?? "", from: wish.from }) });
    });
    return answer === null ? "unanswered" : answer === "deny" ? "denied" : issue(answer);
  }

  /** The owner's answer to the question that waits in their chat. False: it isn't waiting (any more). */
  answer(chat: string, id: string, a: Answer): boolean {
    const w = this.waiting.get(chat);
    if (!w || w.id !== id) return false;
    if (a === "chat") this.db.query("UPDATE chats SET search_allowed_at = ? WHERE id = ? AND incognito = 0").run(Date.now(), chat);
    w.settle(a);
    return true;
  }

  private standing(person: string, chat: string): boolean {
    return !!this.db.query("SELECT 1 FROM chats WHERE id = ? AND user_id = ? AND incognito = 0 AND search_allowed_at IS NOT NULL").get(chat, person);
  }

  /** From now on it asks again in this chat. */
  takeBack(chat: string) {
    this.db.query("UPDATE chats SET search_allowed_at = NULL WHERE id = ?").run(chat);
  }

  /** The server stops. Nobody can answer any more, and the replies stay as they are: the next start marks them interrupted. */
  shutdown() {
    for (const w of [...this.waiting.values()]) w.drop();
  }
}
