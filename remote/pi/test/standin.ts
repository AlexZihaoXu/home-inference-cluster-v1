// A small server that speaks the protocol of docs/remote-sessions.md, for tests: it does what a server and its pages would do.
// Also runs by itself (`bun test/standin.ts PORT`), told what to do by lines on standard input or by GET /do?…, for the real pi.

import type { ServerWebSocket } from "bun";
import type { Item } from "../hic-core/src/protocol.ts";

type M = Record<string, any>;
export class Standin {
  heard: M[] = [];
  deleted: string[] = [];
  /** What can be fetched, by id. */
  readonly files = new Map<string, string | Uint8Array<ArrayBuffer>>();
  /** What pi brought, by id. */
  readonly given = new Map<string, Uint8Array>();
  bytes = 0;
  /** What a page would show: made only of what was said to it. */
  readonly pages = new Map<string, Map<string, Item>>();
  readonly broken: string[] = [];
  person: M | undefined = { id: "p1", name: "Sam" };
  refuse: M | undefined;
  socket: ServerWebSocket<unknown> | undefined;
  hellos = 0;
  /** Takes nobody in. */
  hold = false;
  private readonly server;
  private waiting: { test: (m: M) => boolean; done: (m: M) => void }[] = [];
  constructor(readonly key: string, port = 0, hostname = "127.0.0.1") {
    this.server = Bun.serve({
      port, hostname,
      fetch: (req, server) => {
        const url = new URL(req.url);
        if (url.pathname === "/v1/remote" && this.hold) return new Response("", { status: 503 });
        if (url.pathname === "/v1/remote") return server.upgrade(req) ? undefined : new Response("", { status: 400 });
        if (url.pathname === "/v1/remote/device" && req.method === "DELETE") { if (req.headers.get("authorization") !== `Bearer ${this.key}`) return new Response("", { status: 401 }); this.deleted.push(url.searchParams.get("id") ?? ""); return new Response(null, { status: 204 }); }
        if (url.pathname.startsWith("/v1/remote/files/") && req.method === "POST") return req.arrayBuffer().then((b) => { this.given.set(url.pathname.slice(17), new Uint8Array(b)); return new Response("{}", { status: req.headers.get("authorization") === `Bearer ${this.key}` ? 200 : 401 }); });
        if (url.pathname.startsWith("/v1/remote/files/")) { const f = this.files.get(url.pathname.slice(17)); return new Response(f ?? "", { status: req.headers.get("authorization") !== `Bearer ${this.key}` ? 401 : f === undefined ? 404 : 200 }); }
        if (url.pathname === "/do") { this.say(JSON.parse(url.searchParams.get("m")!)); return new Response("ok"); }
        if (url.pathname === "/drop") { this.hold = url.searchParams.get("hold") === "1"; this.drop(); return new Response("ok"); }
        if (url.pathname === "/question") {
          const q = this.heard.findLast((m) => m.t === "item" && m.item.kind === "question" && m.item.by === undefined)!;
          this.say({ t: "answer", id: `a${this.heard.length}`, item: q.item.id, ...(url.searchParams.has("text") ? { text: url.searchParams.get("text") } : { choice: Number(url.searchParams.get("choice")) }) });
          return new Response("ok");
        }
        if (url.pathname === "/heard") return Response.json({ heard: this.heard.slice(-Number(url.searchParams.get("n") ?? 50)), broken: this.broken, bytes: this.bytes, hellos: this.hellos, deleted: this.deleted, pages: [...this.pages].map(([v, p]) => [v, [...p.values()]]) });
        return new Response("", { status: 404 });
      },
      websocket: { maxPayloadLength: 256_000, open: (ws) => { this.socket = ws; }, message: (ws, data) => { if (ws === this.socket) this.hear(ws, String(data)); }, close: (ws) => { if (ws === this.socket) this.socket = undefined; } },
    });
  }
  get address(): string { return `http://127.0.0.1:${this.server.port}`; }
  private hear(ws: ServerWebSocket<unknown>, data: string): void {
    this.bytes += data.length;
    const m = JSON.parse(data) as M;
    this.heard.push(m);
    if (this.heard.length > 50_000) this.heard.splice(0, 10_000);
    if (m.t === "hello") {
      this.hellos++;
      if (m.key !== this.key) { ws.send(JSON.stringify({ t: "no", code: "key", text: "no" })); ws.close(); }
      else if (this.refuse) { ws.send(JSON.stringify(this.refuse)); ws.close(); }
      else {
        ws.send(JSON.stringify({ t: "welcome", row: "r1", address: `${process.env.SHOW ?? this.address}/code/r1`, person: this.person }));
        for (const v of this.pages.keys()) { this.pages.set(v, new Map()); ws.send(JSON.stringify({ t: "open", viewer: v })); }
        if (this.pages.size) ws.send(JSON.stringify({ t: "watching", n: this.pages.size }));
      }
    }
    if (m.t === "snap") {
      const p = this.pages.get(m.to);
      if (p) { if (m.n === 0) p.clear(); for (const i of m.items) { if (p.has(i.id)) this.broken.push(`twice: ${i.id}`); p.set(i.id, structuredClone(i)); } }
    }
    if (m.t === "item") for (const p of this.pages.values()) p.set(m.item.id, structuredClone(m.item));
    if (m.t === "add") for (const p of this.pages.values()) { const i = p.get(m.id) as M | undefined; if (i) i.text += m.text; else this.broken.push(`add to nothing: ${m.id}`); }
    this.waiting = this.waiting.filter((w) => { if (!w.test(m)) return true; w.done(m); return false; });
  }
  say(m: M): void {
    if (m.t === "open") this.pages.set(m.viewer, new Map());
    if (m.t === "close") this.pages.delete(m.viewer);
    this.socket?.send(JSON.stringify(m));
    if (m.t === "open" || m.t === "close") this.socket?.send(JSON.stringify({ t: "watching", n: this.pages.size }));
  }
  drop(): void { this.socket?.terminate(); }
  until(test: (m: M) => boolean, ms = 4000): Promise<M> {
    return new Promise((done, no) => { const t = setTimeout(() => no(new Error("never heard it")), ms); this.waiting.push({ test, done: (m) => { clearTimeout(t); done(m); } }); });
  }
  page(v: string): Item[] { return [...(this.pages.get(v)?.values() ?? [])]; }
  stop(): void { void this.server.stop(true); }
}

if (import.meta.main) {
  const s = new Standin(process.env.KEY!, Number(process.argv[2]), process.argv[3] ?? "0.0.0.0");
  console.log(s.address);
}
