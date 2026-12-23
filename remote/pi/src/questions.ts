// Questions of extensions, answered in pi or in HIC, whichever is first. All extensions have the same ctx.ui, so its dialogs can
// be wrapped; pi's own dialog closes when the answer came from HIC. If a version of pi doesn't allow that, or it's a dialog of an
// extension's own making, the page is told that there is a question, without a way to answer it.

import type { ItemOf } from "./protocol.ts";

type Question = ItemOf<"question">;
interface Dialogs {
  select(title: string, options: string[], opts?: Opts): Promise<string | undefined>;
  confirm(title: string, message: string, opts?: Opts): Promise<boolean>;
  input(title: string, placeholder?: string, opts?: Opts): Promise<string | undefined>;
}
interface Opts { signal?: AbortSignal; [k: string]: unknown }

export interface QuestionHost {
  tell: (q: Question) => void;
  /** Whether HIC shows all of it. If not, it can only be answered in pi. */
  whole: (q: Question) => boolean;
  /** Whether a question is open changed, and since when. */
  waiting: (since: number | undefined) => void;
  /** It was answered from HIC; `text` isn't given for something typed, which may be a secret. */
  answered: (text: string | undefined) => void;
}
interface Open { q: Question; resolve: (v: unknown) => void; close: AbortController | undefined; value: (a: { choice?: number; text?: string }) => { value: unknown; answer: string; typed: boolean } | undefined }

/** Dialogs also show that something is loading: only what stays for a moment is a question. */
const MOMENT = 800;

export class Questions {
  /** While one of our own dialogs is open: those aren't for HIC. */
  own = false;
  private readonly host: QuestionHost;
  private readonly open = new Map<string, Open>();
  private readonly undo: (() => void)[] = [];
  private live = true;
  private other: Question | undefined;
  private soon: ReturnType<typeof setTimeout> | undefined;
  private n = 0;
  constructor(host: QuestionHost) { this.host = host; }

  wrap(ui: Dialogs): void {
    const swap = <K extends keyof Dialogs>(name: K, make: (was: Dialogs[K]) => Dialogs[K]) => {
      try {
        const was = ui[name], ours = make(was);
        ui[name] = ours;
        if (ui[name] !== ours) return;
        // If somebody wrapped ours since, it stays there and only passes things on.
        this.undo.push(() => { if (ui[name] === ours) ui[name] = was; });
      } catch { /* can't be changed in this version */ }
    };
    const on = () => this.live && !this.own;
    swap("select", (was) => (title, options, opts) => {
      if (!on()) return was.call(ui, title, options, opts);
      return this.ask({ title, text: "", options: [...options], input: false }, opts, (o) => was.call(ui, title, options, o), (v) => v, (a) => {
        const i = a.choice;
        return i === undefined || options[i] === undefined ? undefined : { value: options[i], answer: options[i], typed: false };
      });
    });
    swap("confirm", (was) => (title, message, opts) => {
      if (!on()) return was.call(ui, title, message, opts);
      return this.ask({ title, text: message, options: ["Yes", "No"], input: false }, opts, (o) => was.call(ui, title, message, o), (v) => (v ? "Yes" : "No"), (a) => (a.choice === 0 || a.choice === 1 ? { value: a.choice === 0, answer: a.choice === 0 ? "Yes" : "No", typed: false } : undefined)) as Promise<boolean>;
    });
    swap("input", (was) => (title, placeholder, opts) => {
      if (!on()) return was.call(ui, title, placeholder, opts);
      // What was typed isn't told: it may be a password.
      return this.ask({ title, text: placeholder ?? "", options: [], input: true }, opts, (o) => was.call(ui, title, placeholder, o), () => undefined, (a) => (typeof a.text === "string" ? { value: a.text, answer: "", typed: true } : undefined));
    });
  }

  private ask<T>(about: Pick<Question, "title" | "text" | "options" | "input">, opts: Opts | undefined, run: (o: Opts) => Promise<T>, say: (v: T) => string | undefined, value: Open["value"]): Promise<T> {
    const q: Question = { kind: "question", id: this.id(), at: Date.now(), ...about };
    if (!this.host.whole(q)) q.there = true;
    const close = new AbortController();
    const outer = opts?.signal, pass = () => close.abort();
    if (outer?.aborted) close.abort(); else outer?.addEventListener("abort", pass, { once: true });
    return new Promise<T>((resolve, reject) => {
      this.open.set(q.id, { q, resolve: resolve as (v: unknown) => void, close, value });
      this.host.tell(q);
      this.waits();
      const over = () => { outer?.removeEventListener("abort", pass); this.waits(); };
      run({ ...opts, signal: close.signal }).then((v) => {
        // Answered from HIC already: this is only pi's dialog that closes.
        if (this.open.delete(q.id)) this.host.tell({ ...q, answer: v === undefined ? "" : (say(v) ?? ""), by: "pi" });
        over();
        resolve(v);
      }, (e) => { if (this.open.delete(q.id)) this.host.tell({ ...q, answer: "", by: "pi" }); over(); reject(e as Error); });
    });
  }

  /** An answer from HIC. Gives why not: there's no such question (any more) or that's no answer to it, or it isn't for HIC. */
  answer(id: string, a: { choice?: number; text?: string }): "answered" | "there" | undefined {
    const o = this.open.get(id);
    if (o?.q.there) return "there";
    const v = o?.value(a);
    if (!o || !v) return "answered";
    this.open.delete(id);
    this.host.tell({ ...o.q, answer: v.answer, by: "hic" });
    this.host.answered(v.typed ? undefined : v.answer);
    // First the answer, then the dialog closes, which would say "nothing".
    o.resolve(v.value);
    o.close?.abort();
    this.waits();
    return undefined;
  }
  /** As Escape would: none of them is answered. */
  dismiss(): void { for (const o of [...this.open.values()]) o.close?.abort(); }

  /** pi's own word that a dialog is there. For those that aren't wrapped. */
  began(kind: string, title: string | undefined): void {
    if (this.own || !this.live || this.open.size > 0 || this.other) return;
    const show = () => {
      if (!this.live || this.open.size > 0) return;
      this.other = { kind: "question", id: this.id(), at: Date.now(), title: title ?? "", text: "", options: [], input: false };
      this.host.tell(this.other);
      this.waits();
    };
    clearTimeout(this.soon);
    if (kind !== "custom") { show(); return; }
    this.soon = setTimeout(() => { try { show(); } catch { /* it's only told */ } }, MOMENT);
    this.soon.unref?.();
  }
  ended(): void {
    clearTimeout(this.soon);
    const q = this.other;
    if (!q) return;
    this.other = undefined;
    this.host.tell({ ...q, answer: "", by: "pi" });
    this.waits();
  }

  private waits(): void { this.host.waiting([...this.open.values()][0]?.q.at ?? this.other?.at); }
  private id(): string { return `q${Date.now().toString(36)}.${this.n++}`; }

  /** Everything as it was before. Open dialogs stay open in pi. */
  close(): void {
    this.live = false;
    clearTimeout(this.soon);
    for (const u of this.undo.splice(0)) u();
  }
}
