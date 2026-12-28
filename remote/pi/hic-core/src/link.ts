// The connection to the server: it comes back by itself, sends no faster than the server takes it, and never makes anyone wait.

import type { Said } from "./protocol.ts";

/** As much of WebSocket as is used. */
export interface Socket {
  readyState: number; bufferedAmount: number;
  send(data: string): void; close(code?: number, reason?: string): void;
  addEventListener(type: string, listener: (e: any) => void): void;
}
export type Heard = { t: string } & Record<string, unknown>;

export interface LinkOptions {
  url: string;
  hello: () => Said;
  /** Something from the server, `welcome` and `no` too. */
  hear: (m: Heard) => void;
  /** The connection is there (after `welcome`), or not. */
  up: (on: boolean) => void;
  /** Too much was waiting, so what pages were to be told was thrown away; now there's room again. */
  lost: () => void;
  /** How long the server took to answer, in ms; null: it has been silent for too long. */
  beat?: (ms: number | null) => void;
  make?: (url: string) => Socket;
  /** For tests: how long things take, in ms. */
  every?: number; dead?: number; first?: number; most?: number; answer?: number;
}

/** What a page is told, which it can get again as a whole. */
const CONTENT = new Set(["snap", "item", "add", "out", "file", "tree"]);
/** Of these only the newest counts. */
const NEWEST = new Set(["state", "facts", "replies", "programs"]);
/** Bytes and messages a second, and how many of them at once: a little less than the server allows. */
const RATE = 800_000, BURST = 1_500_000, MESSAGES = 80, AT_ONCE = 250;
const WAITING = 6_000_000, BUFFERED = 1_000_000;
/** A server that restarts is back by then. */
const SOON = 60_000;

interface Waiting { t: string; text: string; bytes: number; add?: { id: string; text: string } }

export class Link {
  private readonly o: LinkOptions;
  private socket: Socket | undefined;
  private ready = false;
  private over = false;
  private tries = 0;
  private queue: Waiting[] = [];
  private bytes = 0;
  private lost = false;
  private room = BURST;
  private turns = AT_ONCE;
  private roomAt = Date.now();
  private heard = 0;
  /** The question that is on its way: its number, and when it was asked. */
  private asked: { n: number; at: number } | undefined;
  private askedAt = 0;
  private beats = 0;
  private again: ReturnType<typeof setTimeout> | undefined;
  private pump: ReturnType<typeof setTimeout> | undefined;
  private watch: ReturnType<typeof setInterval> | undefined;
  /** How long the server asked to wait before the next try. */
  private wait = 0;
  /** It said that it's back soon: until then it's tried more often. */
  private soon = 0;

  constructor(o: LinkOptions) { this.o = o; }
  get up(): boolean { return this.ready; }

  start(): void {
    if (this.over || this.socket) return;
    let socket: Socket;
    try { socket = (this.o.make ?? ((url) => new WebSocket(url) as unknown as Socket))(this.o.url); } catch { this.later(); return; }
    this.socket = socket;
    this.heard = Date.now();
    const mine = (f: (e: any) => void) => (e: any) => { if (this.socket === socket) try { f(e); } catch { this.drop(); } };
    socket.addEventListener("open", mine(() => socket.send(JSON.stringify(this.o.hello()))));
    socket.addEventListener("message", mine((e) => this.message(e.data)));
    socket.addEventListener("close", mine(() => this.drop()));
    socket.addEventListener("error", mine(() => this.drop()));
    clearInterval(this.watch);
    const every = this.o.every ?? 10_000;
    this.watch = setInterval(mine(() => {
      const now = Date.now();
      if (now - this.heard > (this.ready ? (this.o.dead ?? 90_000) : (this.o.answer ?? 10_000))) this.drop();
      else if (this.ready) {
        if (this.asked && performance.now() - this.asked.at > every / 2) this.o.beat?.(null);
        if (now - this.askedAt >= every) this.ask();
      }
    }) as () => void, Math.min(2500, every / 4));
    this.watch.unref?.();
  }

  /** Asks how far it is. One question at a time: one without an answer says enough. */
  private ask(): void {
    this.askedAt = Date.now();
    if (!this.asked) this.asked = { n: ++this.beats, at: performance.now() };
    this.socket?.send(JSON.stringify({ t: "ping", n: this.asked.n }));
  }

  private message(data: unknown): void {
    this.heard = Date.now();
    if (typeof data !== "string" || data.length > 1_000_000) return;
    let m: Heard;
    try { m = JSON.parse(data) as Heard; } catch { return; }
    if (m === null || typeof m !== "object" || typeof m.t !== "string" || m.t === "ping") return;
    if (m.t === "pong") {
      if (!this.asked || m.n !== this.asked.n) return;
      const ms = performance.now() - this.asked.at;
      this.asked = undefined;
      this.o.beat?.(ms);
      return;
    }
    if (m.t === "welcome") {
      this.ready = true;
      this.tries = this.soon = 0;
      this.o.hear(m);
      if (this.over) return; // it isn't wanted there
      this.o.up(true);
      this.ask();
      return;
    }
    if (m.t === "no") {
      // Without a time to try again there's no use in it.
      if (typeof m.retry === "number" && m.retry >= 0) this.wait = Math.min(m.retry, 3600) * 1000; else this.over = true;
      this.o.hear(m);
      this.drop();
      return;
    }
    if (m.t === "restarting") this.soon = Date.now() + SOON;
    if (this.ready) this.o.hear(m);
  }

  private drop(): void {
    const socket = this.socket, was = this.ready;
    this.socket = undefined;
    this.ready = false;
    this.asked = undefined;
    this.queue = [];
    this.bytes = 0;
    this.lost = false;
    clearInterval(this.watch);
    clearTimeout(this.pump);
    this.pump = undefined;
    try { socket?.close(); } catch { /* it's gone */ }
    if (was) this.o.up(false);
    this.later();
  }

  /** It's there: no use in waiting any longer. */
  hurry(): void { if (!this.over && !this.socket) { clearTimeout(this.again); this.start(); } }

  private later(): void {
    if (this.over) return;
    const most = Math.min(this.o.most ?? 30_000, Date.now() < this.soon ? 3000 : Infinity), first = this.o.first ?? 1000;
    // Some chance in it, so that not everybody comes back at once.
    const ms = Math.max(this.wait, Math.min(most, first * 2 ** Math.min(this.tries++, 10)) * (0.75 + Math.random() * 0.5));
    this.wait = 0;
    clearTimeout(this.again);
    this.again = setTimeout(() => this.start(), ms);
    this.again.unref?.();
  }

  /** Nothing is kept for later while there is no connection: it begins with everything that counts. */
  send(m: Said): void {
    if (!this.ready || this.over) return;
    const content = CONTENT.has(m.t);
    if (content && this.lost) return;
    const last = this.queue.at(-1);
    if (m.t === "add" && last?.add && last.add.id === m.id && last.bytes < 60_000) {
      const add = { id: last.add.id, text: last.add.text + String(m.text) };
      this.put(this.queue.length - 1, { t: "add", id: add.id, text: add.text }, add);
    } else if (NEWEST.has(m.t) && this.queue.some((q) => q.t === m.t)) this.put(this.queue.findIndex((q) => q.t === m.t), m);
    else this.put(this.queue.length, m, m.t === "add" ? { id: String(m.id), text: String(m.text) } : undefined);
    if (this.bytes > WAITING) {
      this.lost = true;
      this.queue = this.queue.filter((q) => !CONTENT.has(q.t));
      this.bytes = this.queue.reduce((n, q) => n + q.bytes, 0);
    }
    this.flow();
  }
  private put(at: number, m: Said, add?: { id: string; text: string }): void {
    const text = JSON.stringify(m), bytes = Buffer.byteLength(text), was = this.queue[at];
    this.queue[at] = { t: m.t, text, bytes, ...(add ? { add } : {}) };
    this.bytes += bytes - (was?.bytes ?? 0);
  }

  private flow(): void {
    const socket = this.socket;
    if (this.pump || !socket || !this.ready) return;
    const now = Date.now();
    this.room = Math.min(BURST, this.room + ((now - this.roomAt) * RATE) / 1000);
    this.turns = Math.min(AT_ONCE, this.turns + ((now - this.roomAt) * MESSAGES) / 1000);
    this.roomAt = now;
    try {
      while (this.queue.length > 0 && this.room > 0 && this.turns >= 1 && socket.bufferedAmount < BUFFERED) {
        const q = this.queue.shift()!;
        this.bytes -= q.bytes;
        this.room -= q.bytes;
        this.turns--;
        socket.send(q.text);
      }
    } catch { this.drop(); return; }
    if (this.queue.length > 0 || this.lost) {
      this.pump = setTimeout(() => {
        this.pump = undefined;
        if (this.lost && this.queue.length === 0 && (this.socket?.bufferedAmount ?? 0) < BUFFERED / 4) { this.lost = false; try { this.o.lost(); } catch { this.drop(); } }
        this.flow();
      }, 50);
      this.pump.unref?.();
    }
  }

  /** Says goodbye and ends for good. Resolves when it's out, or soon: pi doesn't wait for a network. */
  stop(bye?: Said): Promise<void> {
    if (this.over && !this.socket) return Promise.resolve();
    this.over = true;
    clearTimeout(this.again);
    clearTimeout(this.pump);
    clearInterval(this.watch);
    const socket = this.socket, ready = this.ready;
    this.socket = undefined;
    this.ready = false;
    this.queue = [];
    if (!socket) return Promise.resolve();
    return new Promise((done) => {
      const t = setTimeout(done, 300);
      t.unref?.();
      try {
        socket.addEventListener("close", () => { clearTimeout(t); done(); });
        if (ready && bye) socket.send(JSON.stringify(bye));
        socket.close(1000);
      } catch { clearTimeout(t); done(); }
    });
  }
}
