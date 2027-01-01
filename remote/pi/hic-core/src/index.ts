// The extension: pi's events and commands on one side, a shared session (share.ts) on the other. pi waits for what these handlers
// do, so none of them waits for anything, and no error gets out.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getAgentDir, type ExtensionAPI, type ExtensionCommandContext, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Feed, isWhole } from "./feed.ts";
import { isImage, note, type Saved } from "./files.ts";
import { MARK, textOf, type Entry, type Mark, type Message, type Result } from "./items.ts";
import * as look from "./look.ts";
import { Coming, Commands, wholeNames, type Suggests } from "./commands.ts";
import { Browse } from "./browse.ts";
import { Finder } from "./find.ts";
import { Footer } from "./footer.ts";
import { Glide } from "./glide.ts";
import { ServerLoad } from "./load.ts";
import { Trees } from "./tree.ts";
import { Computer, MOST_AT_ONCE } from "./computer.ts";
import { gather, versionOf, type Parts } from "./hub.ts";
import { Mailbox } from "./mailbox.ts";
import { summarized, whole } from "./merge.ts";
import { cleanName, firstWords, remoteName } from "./named.ts";
import { Models, type Registry } from "./models.ts";
import { Outage, type Away } from "./outage.ts";
import { oneLine, type Ended, type ItemOf } from "./protocol.ts";
import { provide } from "./provider.ts";
import { openPs } from "./ps.ts";
import { Questions } from "./questions.ts";
import { carryOut, clearFormer, makePlan, readSetup, stateFile, tellServer, type Setup } from "./remove.ts";
import { Runs } from "./runs.ts";
import { Share, type Now } from "./share.ts";
import { Waiting, without } from "./waiting.ts";
import { span } from "./tell.ts";
import { blockView, dialogView, draw, linesView, type Theme } from "./view.ts";

/** What /reload would lose: the module is loaded again, the process stays. */
interface Handover { session: string; at: number; ms: Map<string, number>; questions: ItemOf<"question">[] }
const HANDOVER = Symbol.for("hic.remote.handover");
const box = globalThis as unknown as Record<symbol, Handover | undefined>;
/** A message from HIC, as it came. */
interface FromHic { text: string; files?: Saved[] }
/** /new in a shared session: the next one is shared for the same person. `typed`: in HIC, not in pi. */
interface Renewal { session: string; at: number; server: string; person: string; typed?: true }
const RENEWAL = Symbol.for("hic.remote.renewal"), VERSION = versionOf(import.meta.url);
const renewals = globalThis as unknown as Record<symbol, Renewal | undefined>;

export default async function (pi: ExtensionAPI): Promise<void> {
  const folder = dirname(dirname(fileURLToPath(import.meta.url))), agentDir = getAgentDir();
  const computer = new Computer(stateFile(agentDir));
  let ctx: ExtensionContext | undefined, share: Share | undefined, feed: Feed | undefined, questions: Questions | undefined;
  let working = false, since = Date.now(), ended: Ended | undefined, asked: number | undefined, compacting = false, madeSince = 0, halted = false;
  /** Messages from HIC that pi hasn't begun with. */
  const coming = new Coming<FromHic>();
  /** What waited when it was interrupted from HIC: pi gets it as soon as it has stopped. */
  let next: FromHic[] = [];
  /** Whoever waits for pi to begin with making room. */
  let making: ((why?: string) => void) | undefined;
  /** Whoever waits for pi to begin with a new session, and the one that this was begun from. */
  let renewing: ((why?: string) => void) | undefined;
  let after: string | undefined;
  /** Whoever waits for pi to begin with loading its packages again. */
  let reloading: ((why?: string) => void) | undefined;
  /** Whoever waits for what pi's prompt is made of. */
  let asking: (() => void) | undefined;
  let shown: look.Block | undefined;
  /** The key: it's hidden wherever it turns up. */
  let hidden: string[] = [];
  let bashWatch: ReturnType<typeof setInterval> | undefined;

  /** Nothing of ours may ever be pi's problem. */
  const safe = <A extends unknown[]>(f: (...a: A) => void) => (...a: A): void => { try { f(...a); } catch { /* sharing isn't worth a broken session */ } };

  // ---- what is seen in pi ----

  /** The model, and whether it's one of HIC's: those have the names that people know. */
  const chosen = () => { const m = ctx?.model, ours = m !== undefined && m.provider === here?.provider; return m && { provider: m.provider, id: m.id, name: (ours && oneLine(m.name, 40)) || m.id, ours }; };
  const called = () => cleanName(pi.getSessionName());
  const footer = new Footer({ name: () => pi.getSessionName() ?? "", model: chosen }), glide = new Glide();
  /** How the server is doing: said over the connection of a shared session, or asked for when it isn't shared. */
  const server = new ServerLoad({ access: async () => { const a = ctx && (await access(ctx)); return a && !Array.isArray(a) ? { address: a.setup.address, key: a.key } : undefined; }, changed: () => line() });
  /** Drawn up to 30 times a second while a number moves. */
  const line = safe(() => {
    if (!footer.on) return;
    const { load } = server, show = (name: string, to: number | undefined) => glide.show(name, to, line), ms = show("ms", share?.up ? share.ms : undefined);
    const shared = share && { up: share.up, gone: share.gone, slow: share.slow, ms: share.ms, title: share.title, shown: ms };
    footer.show({ forms: load ? look.server({ ...load, speed: show("speed", load.speed), watts: show("watts", load.watts), temp: show("temp", load.temp) }) : [], ...(shared ? { remote: look.remote(shared), status: look.status(shared) } : {}) });
  });

  const status = safe(() => {
    if (!ctx) return;
    if (footer.on) {
      server.update(chosen()?.ours === true, share?.load);
      line();
      return;
    }
    const theme = ctx.ui.theme as unknown as Theme;
    ctx.ui.setStatus("hic", share ? look.status(share).map((p) => theme.fg(p.role, p.text)).join("") : undefined);
  });
  const show = safe((b: look.Block | undefined) => {
    if (!ctx || (!b && !shown)) return;
    shown = b;
    if (ctx.mode === "tui") ctx.ui.setWidget("hic", b ? (_tui, theme) => blockView(b, theme as unknown as Theme) : undefined);
    else if (b) ctx.ui.notify(look.plainText(b), "info");
  });
  /** Somebody goes on working. */
  const tidy = () => { if (shown && ctx?.mode === "tui") show(undefined); };
  const mark = safe((m: Omit<Mark, "from">) => pi.appendEntry(MARK, { from: "hic", ...m } satisfies Mark));

  async function choose<T extends string>(c: ExtensionContext, d: look.Dialog<T>): Promise<T | undefined> {
    if (questions) questions.own = true;
    // One thing at a time: what was shown comes back if nothing is chosen.
    const before = shown;
    show(undefined);
    const pick = await ask(c, d).finally(() => { if (questions) questions.own = false; });
    if (pick === undefined && before && !shown && c.mode === "tui") show(before);
    return pick;
  }
  async function ask<T extends string>(c: ExtensionContext, d: look.Dialog<T>): Promise<T | undefined> {
    if (c.mode === "tui") return await c.ui.custom<T | undefined>((tui, theme, keys, done) => dialogView(d, theme as unknown as Theme, keys as never, () => tui.requestRender(), done) as never);
    const label = await c.ui.select(look.plainText(d.body), d.choices.map((x) => x.label));
    return d.choices.find((x) => x.label === label)?.value;
  }

  // ---- sharing ----

  /** The session has the mark of a shared one in its name, for pi's list of sessions. */
  const named = (): void => {
    const c = ctx?.sessionManager, was = pi.getSessionName();
    if (!share || !c) return;
    const name = remoteName(was, c.getSessionId(), () => firstWords(c.getBranch()));
    if (name && name !== was) pi.setSessionName(name);
  };
  const now = (): Now => (compacting ? { state: "working", since: madeSince, room: true } : asked !== undefined ? { state: "question", since: asked } : working ? { state: "working", since } : { state: "idle", since, ...(ended ? { ended } : {}) });
  const commands = new Commands({
    others: () => pi.getCommands(), model: () => ctx?.model, level: () => ctx?.thinkingLevel ?? pi.getThinkingLevel(),
    // Those that were chosen for this session, as in pi's own list.
    models: () => { const chosen = ctx?.scopedModels ?? []; return chosen.length > 0 ? chosen.map((s) => s.model) : (ctx?.modelRegistry.getAvailable() ?? []); },
    ours: () => here?.provider,
    setModel: (m) => pi.setModel(m), setLevel: (l) => pi.setThinkingLevel(l as Parameters<typeof pi.setThinkingLevel>[0]),
    rename: (name) => { pi.setSessionName(name); named(); share?.sayFacts(); status(); },
    run: (text) => pi.sendUserMessage(text, { deliverAs: "steer", expandPromptTemplates: true }),
    // Only a command may do that, so it's one of ours.
    renew: () => new Promise((done) => {
      if (renewing) { done("failed"); return; }
      const begun = (why?: string) => { clearTimeout(late); if (renewing === begun) renewing = undefined; done(why); };
      const late = setTimeout(() => begun(), 10_000);
      renewing = begun;
      pi.sendUserMessage("/hic new", { expandPromptTemplates: true });
    }),
    // The same. pi only does it when it's done, and would say so on its own screen alone.
    reload: () => new Promise((done) => {
      if (working || compacting || next.length > 0 || ctx?.isIdle() === false) { done("atwork"); return; }
      if (reloading) { done("failed"); return; }
      const begun = (why?: string) => { clearTimeout(late); if (reloading === begun) reloading = undefined; done(why); };
      const late = setTimeout(() => begun("failed"), 10_000);
      reloading = begun;
      pi.sendUserMessage("/hic reload", { expandPromptTemplates: true });
    }),
    compact: (instructions) => new Promise((done) => {
      if (!ctx?.model) { done("model"); return; }
      if (compacting) { done("making"); return; }
      const begun = (why?: string) => { clearTimeout(late); if (making === begun) making = undefined; done(why); };
      // It may first have to stop something that takes its time; the page can't wait longer.
      const late = setTimeout(() => begun(), 10_000);
      making = begun;
      ctx.compact({
        ...(instructions ? { customInstructions: instructions } : {}),
        onError: (e) => { begun(/nothing to compact|already compacted/i.test(e.message) ? "small" : "failed"); room(); },
      });
    }),
  });
  const run = (text: string) => {
    try { return commands.run(text)?.then((r) => { if (!r.why && text.trim() !== "/new") { mark({ what: "command", command: text.trim().slice(0, 500) }); feed?.sync(); } return r; }); } catch { return Promise.resolve({ why: "failed" }); }
  };
  const deliver = (whole: FromHic) => {
    const { text, files = [] } = whole;
    const w = commands.written(text), sees = ctx?.model?.input.includes("image") ?? false;
    // Images are in the message itself, if the model can see them; what is named at its end is on the disk.
    const images = files.filter((f) => sees && isImage(f)).flatMap((f) => { try { return [{ f, part: { type: "image" as const, mimeType: f.type, data: readFileSync(f.path).toString("base64") } }]; } catch { return []; } });
    // (The space is for pi, which reads the name of a skill up to one.)
    const said = files.length === 0 ? (w?.text ?? text) : `${w ? `${w.text} ` : text.trimEnd()}${text.trim() ? "\n\n" : ""}${note(files)}`;
    coming.add({
      whole,
      ...(w ? { ...w, typed: text.trim() } : { text: said.trim() }),
      ...(files.length > 0 ? { files: files.filter((f) => !images.some((i) => i.f === f)).map((f) => f.name) } : {}),
    });
    pi.sendUserMessage(images.length > 0 ? [{ type: "text", text: said }, ...images.map((i) => i.part)] : said, { deliverAs: "steer", ...(w ? { expandPromptTemplates: true } : {}) });
  };
  const held = new Waiting<FromHic>(deliver, () => share !== undefined);

  const goOn = () => {
    const all = next;
    next = [];
    setTimeout(safe(() => { if (share) for (const m of all) { if (compacting) held.add(m); else deliver(m); } }), 30).unref?.();
    // It goes on at once, so that it stopped is only told if it doesn't.
    setTimeout(safe(() => { if (!working) share?.sayState(); }), 1500).unref?.();
  };

  function begin(c: ExtensionContext, setup: Setup, key: string, over?: Handover, again = false): void {
    const f = feed;
    if (!f) return;
    hidden = [key];
    questions?.close();
    questions = new Questions({
      tell: safe((q) => f.question(q)),
      whole: (q) => { try { return isWhole(q, hidden); } catch { return false; } },
      waiting: safe((at) => { if (at === asked) return; asked = at; share?.sayState(); }),
      answered: (answer) => mark({ what: "answer", ...(answer === undefined ? {} : { answer }) }),
    });
    questions.wrap(c.ui as never);
    share = new Share({
      setup, key, computer, feed: f, runs, browse, tree, finder, quiet: over !== undefined, again, ...(after ? { after } : {}),
      host: {
        session: { id: c.sessionManager.getSessionId(), name: called, folder: c.cwd },
        now,
        facts: () => {
          const u = ctx?.getContextUsage(), m = ctx?.model;
          return { model: m?.name || m?.id || "", level: ctx?.thinkingLevel ?? "", own: chosen()?.ours === true, context: u && u.contextWindow > 0 ? { used: u.tokens ?? 0, size: u.contextWindow } : null, name: called() };
        },
        send: (text, files) => {
          if (!ctx?.model) return "model";
          if (files && !commands.takesFiles(text)) return "plain";
          const m = { text, ...(files ? { files } : {}) };
          // pi takes nothing while it makes room; it gets it right after.
          if (compacting && !held.add(m)) return "busy";
          if (!compacting) deliver(m);
          share?.sayWaits();
          return undefined;
        },
        todos: () => parts.todos?.list ?? [],
        waits: () => [...next, ...coming.waits(), ...held.waits()].map((m) => ({ text: m.text, files: (m.files ?? []).map((f) => f.name) })),
        run, commands: () => commands.list(hidden),
        answer: (item, a) => (questions ? questions.answer(item, a) : "answered"),
        stop: () => {
          // Said when pi has stopped, so that it's below what was stopped.
          if (working) halted = true; else if (asked !== undefined) mark({ what: "stop" });
          questions?.dismiss();
          ctx?.abort();
        },
        // Without a screen, pi keeps what waits when it's stopped, and would read it twice.
        interrupt: c.mode !== "tui" ? undefined : () => {
          const waits = compacting ? [] : coming.unread();
          // It has just begun with them, or does once it has made room: then there is nothing to stop.
          if (waits.length === 0 || next.length > 0) return;
          next = waits.map((w) => w.whole);
          coming.clear();
          questions?.dismiss();
          ctx?.abort();
          try { const ui = (ctx ?? c).ui, was = ui.getEditorText(), now = without(was, waits); if (now !== was) ui.setEditorText(now); } catch { /* they stand there too */ }
          if (!working) goOn();
        },
        rename: (name) => { pi.setSessionName(name); named(); share?.sayFacts(); status(); },
        line: c.mode === "tui", show, changed: status,
        leaves: (on) => { if (on) outage?.goodbye(); else outage?.linked(); },
        ended: (b) => { void end("off"); show(b); },
      },
    });
    named();
    status();
  }

  function end(why?: "off" | "closed" | "new"): Promise<void> {
    const s = share;
    share = undefined;
    held.drop();
    next = [];
    asked = undefined;
    questions?.close();
    questions = undefined;
    clearInterval(bashWatch);
    status();
    return s ? s.close(why) : Promise.resolve();
  }

  /** The provider's address and key, or what is missing. */
  async function access(c: ExtensionContext): Promise<{ setup: Setup; key: string } | look.Block> {
    const setup = readSetup(folder);
    if (!setup || !c.modelRegistry.getProvider(setup.provider)) return look.notSetUp();
    const auth = await c.modelRegistry.getProviderAuth(setup.provider).catch(() => undefined);
    const key = auth?.auth.apiKey;
    if (!key) return look.noKey(setup.provider);
    // The key only ever goes to the server that it's for.
    let origin = "";
    try { origin = new URL(c.modelRegistry.getProvider(setup.provider)?.baseUrl ?? auth.auth.baseUrl ?? "").origin; } catch { /* none */ }
    return origin === setup.address ? { setup, key } : look.otherServer(setup.provider);
  }

  async function start(c: ExtensionContext, over?: Handover, again = false): Promise<void> {
    const a = await access(c);
    if (share || (again && ctx !== c)) return;
    if (Array.isArray(a)) { show(a); return; }
    try { begin(c, a.setup, a.key, over, again); } catch { void end(); show(look.cantWrite(computer.file)); }
  }
  const stop = () => { share?.forget(); void end("off"); show(look.stopped()); };

  /** The package was removed from outside while this runs. */
  const gone = (): boolean => {
    if (existsSync(join(folder, "package.json"))) return false;
    if (share) void end("off");
    show(look.removedElsewhere());
    return true;
  };

  // ---- commands ----

  pi.registerCommand("remote-control", {
    description: "Remote control of this session, to follow it on HIC and reply from there: /remote-control [session name]",
    handler: async (args: string, c: ExtensionCommandContext) => {
      ctx = c;
      if (gone()) return;
      const name = oneLine(args, 100);
      if (name) pi.setSessionName(name);
      show(undefined);
      if (!share) await start(c);
      else if (!name) show(share.up ? look.sharing(share.address, share.person.name) : look.notReached());
    },
  });
  pi.registerCommand("remote-control-off", {
    description: "Turn off remote control of this session",
    handler: async (_args: string, c: ExtensionCommandContext) => {
      ctx = c;
      if (gone()) return;
      if (share) stop(); else show(look.notShared());
    },
  });

  async function remove(c: ExtensionCommandContext): Promise<void> {
    const plan = makePlan(agentDir, folder);
    const pick = await choose(c, look.removeDialog(plan));
    if (!pick || pick === "no") return;
    show(undefined);
    await end("off");
    await parts.cron?.stopAll();
    await parts.agents?.stopAll();
    await parts.background?.stopAll();
    await tellServer(plan);
    const what = pick === "plugin" ? "plugin" : "all", problems = carryOut(plan, what, pick === "all");
    const block = look.removed(plan, what, problems, pick === "keep-copies"), ui = c.ui, tui = c.mode === "tui";
    const idle = c.isIdle();
    if (!idle) block.push({ parts: [{ text: "Finish with /reload when pi is done", role: "muted" }] });
    const tell = () => { const theme = ui.theme as unknown as Theme; ui.notify(tui ? draw(block, process.stdout.columns || 80, theme, 1).map((l) => l.slice(1)).join("\n") : look.plainText(block), "info"); };
    // pi forgets the models and these commands. What is said after it stays.
    if (idle) await c.reload();
    tell();
  }

  /** How many helpers work at once: kept for all sessions of this computer, and those that wait begin right away. */
  async function atOnce(c: ExtensionCommandContext, asked: string): Promise<void> {
    const n = Number(asked || (await choose(c, look.helpersDialog(computer.atOnce(), MOST_AT_ONCE))) || NaN);
    if (!asked && Number.isNaN(n)) return;
    if (!Number.isInteger(n) || n < 1 || n > MOST_AT_ONCE) { show(look.helpersNumber(MOST_AT_ONCE)); return; }
    try { computer.setAtOnce(n); } catch { show(look.cantWrite(computer.file, "This setting")); return; }
    parts.agents?.more();
    show(look.helpersSet(n));
  }

  const HIC = [{ value: "subagents", label: "subagents", description: "How many subagents work at once: /hic subagents 6" }, { value: "remove", label: "remove", description: "Remove HIC from pi" }];
  const offerHic = () => pi.registerCommand("hic", {
    description: look.aboutHic(parts.agents !== undefined),
    getArgumentCompletions: (prefix: string) => { const all = HIC.filter((x) => x.value.startsWith(prefix) && (x.value !== "subagents" || parts.agents)); return all.length > 0 ? all : null; },
    handler: async (args: string, c: ExtensionCommandContext) => {
      ctx = c;
      if (gone()) return;
      if (args.trim() === "prompt" && asking) { parts.agents?.prompted(c.getSystemPromptOptions()); asking(); return; }
      if (args.trim() === "new" && renewing && share) {
        renewals[RENEWAL] = { session: c.sessionManager.getSessionId(), at: Date.now(), server: share.server, person: share.person.id, typed: true };
        const began = await c.newSession().then((r) => !r.cancelled, () => false);
        if (!began) { renewals[RENEWAL] = undefined; renewing?.("failed"); }
        return;
      }
      if (args.trim() === "reload" && reloading) {
        // The page hears it before the connection ends for a moment. After it this copy of the package is over.
        reloading();
        await new Promise((r) => setTimeout(r, 0));
        await c.reload();
        return;
      }
      if (args.trim().toLowerCase() === "remove") { await remove(c); return; }
      const helpers = /^(?:subagents?|helpers?)(?:\s+(.*))?$/i.exec(args.trim());
      if (helpers && parts.agents) { await atOnce(c, helpers[1] ?? ""); return; }
      const setup = readSetup(folder);
      if (!setup) { show(look.notSetUp()); return; }
      const pick = await choose(c, look.hicDialog({ provider: setup.provider, shared: share !== undefined, up: share?.up ?? false, pages: share?.pages ?? 0, ms: share?.ms, helpers: parts.agents?.on ? computer.atOnce() : undefined }));
      if (pick === "helpers") await atOnce(c, "");
      if (pick === "share" && !share) { show(undefined); await start(c); }
      if (pick === "stop" && share) stop();
      if (pick === "remove") await remove(c);
    },
  });

  pi.registerEntryRenderer(MARK, (entry, _options, theme) => {
    const m = entry.data as Mark | undefined;
    // One line, which changes: what comes when it's over is only for that.
    if (m?.what === "away" && m.away) { const a = m.away; return a.state === "waiting" ? (linesView(() => [[look.part("muted", look.away(aways.get(a.since) ?? a))]], theme as unknown as Theme, 1) as never) : undefined; }
    const block = m?.what === "message" ? look.fromHic() : m?.what === "answer" ? look.answeredThere(m.answer) : m?.what === "command" ? look.commandFromHic(m.command) : m?.what === "stop" ? look.stoppedByHic() : undefined;
    return block ? (blockView(block, theme as unknown as Theme, 1, false) as never) : undefined;
  });

  // ---- the parts, shared or not ----

  const parts: Parts = {}, say = (m: Parameters<Share["say"]>[0]) => share?.say(m), mail = new Mailbox(pi, () => !compacting), runs = new Runs(pi, parts, say);
  const can = (): look.Can => ({ commands: parts.background !== undefined, helpers: parts.agents !== undefined, ...(parts.cron ? { jobs: true } : {}) });
  const base = {
    v: VERSION, parts, computer, agentDir, mail, runs, say,
    ours: () => here?.provider, access: async (c: ExtensionContext) => { const a = await access(c); return Array.isArray(a) ? undefined : a; }, secrets: () => hidden,
    open: () => feed?.open === true, itemOf: (call: string) => feed?.itemOf(call),
    ran: safe(() => { runs.count(); share?.sayRuns(); }), listed: safe(() => share?.sayTodos()),
    joined: () => { offerHic(); if (can().commands || can().helpers) offerPs(); },
    // Only a command can ask for it, so it's one of ours, as for /new.
    prompt: async () => {
      if (parts.agents?.knows !== false || asking) return;
      await new Promise<void>((done) => { const late = setTimeout(() => asking?.(), 3000); asking = () => { clearTimeout(late); asking = undefined; done(); }; pi.sendUserMessage("/hic prompt", { expandPromptTemplates: true }); });
    },
  };
  const browse = new Browse({ root: () => ctx!.cwd, say: (m) => share?.say(m), secrets: () => hidden });
  const tree = new Trees({ root: () => ctx!.cwd, say: (m) => share?.say(m) }), finder = new Finder({ root: () => ctx!.cwd });
  const offerPs = () => pi.registerCommand("ps", { description: look.aboutPs(can()), handler: async (_args: string, c: ExtensionCommandContext) => { ctx = c; await openPs(c, runs, can(), glide); } });

  // Before anything is asked of the model, also with `pi -p`.
  pi.on("session_start", async (_e, c) => { try { await parts.artifacts?.begin(c); await parts.notify?.begin(c); } catch { /* pi goes on without them */ } });

  // ---- requests to HIC's models, shared or not ----

  const here = readSetup(folder);
  /** Each time that HIC or a model was away, for its line in the terminal. */
  const aways = new Map<number, Away>();
  const outage = here && new Outage({
    address: here.address,
    changed: safe((a) => {
      const was = aways.get(a.since);
      aways.set(a.since, a);
      if (a.state === "back") share?.hurry();
      // Print and JSON mode have only this.
      if (!ctx) { if (was?.state !== a.state) process.stderr.write(`${look.away(a)}\n`); return; }
      if (ctx.mode !== "tui" && was?.state !== a.state) ctx.ui.notify(look.away(a), "info");
      // Not for the model: pi doesn't give it such entries.
      if (!was || a.state !== "waiting") { mark({ what: "away", away: a }); feed?.sync(); }
      // So that pi draws the line again.
      ctx.ui.setStatus("hic-away", undefined);
    }),
    // Nobody is there with -p, only perhaps a script that waits for its end.
    limited: () => ctx === undefined,
    late: safe((a) => { if (ctx) void parts.notify?.tell(ctx, `${a.why === "offline" ? "The model" : "HIC"} is back after ${span(a.ms ?? 0)}, and pi goes on`).catch(() => {}); }),
  });
  const threads = here && outage && (await provide(pi, here, () => computer.threads(), outage));

  // Which models HIC has and what they can: at the beginning, and now and then while it works.
  let asks: ExtensionContext | undefined;
  const models = here && new Models({
    address: here.address, provider: here.provider, agentDir, registry: () => asks?.modelRegistry as unknown as Registry | undefined,
    key: async () => { const a = asks && (await access(asks)); return a && !Array.isArray(a) && "key" in a ? a.key : undefined; },
    changed: () => { footer.again(); feed?.sync(); share?.sayFacts(); share?.sayCommands(); },
  });
  const fit = safe((_e: unknown, c: ExtensionContext) => { asks = c; void models?.fit(c.model); });
  pi.on("session_start", fit);
  pi.on("model_select", fit);
  pi.on("before_agent_start", fit as never);
  pi.on("turn_start", fit as never);

  // A branch's steps that were put into the conversation. Here and not in the part that does it, so that they stay when that goes.
  pi.on("context_with_system", ((e: { messages: object[] }) => { const all = whole(e.messages); return all && { messages: all }; }) as never);

  // ---- pi's events ----

  const at = () => { since = Date.now(); };
  const known = (e: unknown) => e as Message;

  pi.on("session_start", safe((e, c) => {
    if (e.reason !== "reload") threads?.begin();
    // Print and JSON mode have nobody to share anything.
    if (c.mode !== "tui" && c.mode !== "rpc") return;
    ctx = c;
    if (c.mode === "tui" && here) try { footer.begin(c.ui as never); } catch { /* pi's own stays */ }
    if (c.mode === "tui" && here) try { c.ui.addAutocompleteProvider((current) => wholeNames(current as unknown as Suggests, here.provider) as unknown as typeof current); } catch { /* pi's own names stay */ }
    setTimeout(() => clearFormer(agentDir), 5000).unref?.();
    mail.begin(c, e.reason);
    runs.ctx = c;
    // Helpers come first: monitors and jobs have runs of them.
    try { parts.agents?.begin(c, e.reason); } catch { /* pi works without helpers */ }
    try { parts.background?.begin(c, e.reason); } catch { /* pi's own bash stays */ }
    try { parts.cron?.begin(c, e.reason); } catch { /* and without jobs */ }
    try { parts.todos?.begin(c, true); } catch { /* and without a to-do list */ }
    // pi ended in the middle of a wait.
    for (const x of c.sessionManager.getBranch() as unknown as Entry[]) { const m = x.type === "custom" && x.customType === MARK ? (x.data as Mark | undefined) : undefined; if (m?.what === "away" && m.away) aways.set(m.away.since, m.away); }
    for (const a of [...aways.values()]) if (a.state === "waiting" && a.since !== outage?.now?.since) { const left: Away = { ...a, state: "left" }; aways.set(a.since, left); mark({ what: "away", away: left }); }
    const over = box[HANDOVER];
    box[HANDOVER] = undefined;
    const mine = e.reason === "reload" && over && over.session === c.sessionManager.getSessionId() && Date.now() - over.at < 120_000 ? over : undefined;
    feed = new Feed({ say: (m) => share?.say(m), branch: () => ctx!.sessionManager.getBranch() as unknown as Entry[], secrets: () => hidden, ...(mine ? { ms: mine.ms, questions: mine.questions } : {}) });
    // One in which nothing was said yet has nothing that ended.
    ended = undefined;
    since = Date.now();
    for (const entry of [...c.sessionManager.getBranch()].reverse()) {
      const m = (entry as unknown as Entry).message;
      if (m?.role !== "assistant") continue;
      since = m.timestamp ?? since;
      ended = m.stopReason === "aborted" ? "stopped" : m.stopReason === "error" ? "error" : "done";
      break;
    }
    const from = renewals[RENEWAL];
    renewals[RENEWAL] = undefined;
    if (e.reason === "new" && from && here?.address === from.server && Date.now() - from.at < 120_000) {
      after = from.session;
      try { computer.keep({ id: c.sessionManager.getSessionId(), server: from.server, person: from.person }); } catch { /* it isn't shared then */ }
      if (from.typed) mark({ what: "command", command: "/new" });
    }
    // One that was shared when it was closed goes on being shared, however it's opened again (pi -r, pi -c, /resume).
    if (mine) void start(c, mine).catch(() => {});
    else if (here && computer.shared(c.sessionManager.getSessionId(), here.address)) void start(c, undefined, true).catch(() => {});
    status();
  }));

  pi.on("session_shutdown", async (e) => {
    // The page hears that it's done before the connection ends.
    if (renewing) { renewing(); await new Promise((r) => setTimeout(r, 0)); }
    try { await parts.cron?.close(e.reason); } catch { /* what it knew is in the session but for the last run */ }
    try { await parts.agents?.close(e.reason); } catch { /* they end with the process */ }
    try { await parts.background?.close(e.reason); } catch { /* what still runs ends with the process */ }
    try { outage?.close(); } catch { /* nobody waits any more */ }
    mail.close(e.reason);
    runs.ctx = undefined;
    try {
      if (e.reason === "reload" && share && ctx) box[HANDOVER] = { session: ctx.sessionManager.getSessionId(), at: Date.now(), ms: feed?.ms ?? new Map(), questions: feed?.questions ?? [] };
      if (e.reason === "new" && share && ctx) renewals[RENEWAL] ??= { session: ctx.sessionManager.getSessionId(), at: Date.now(), server: share.server, person: share.person.id };
      clearInterval(bashWatch);
      await end(e.reason === "reload" ? undefined : e.reason === "new" ? "new" : "closed");
    } catch { /* pi goes on */ }
    try { server.end(); glide.end(); footer.end(); } catch { /* the same */ }
    feed = undefined;
    ctx = undefined;
  });

  pi.on("input", safe((e) => { if (e.source !== "extension") tidy(); if (e.streamingBehavior === "steer") for (const x of runs.all) x.wrote(); }));
  // Nothing is given back: that would change the prompt.
  pi.on("before_agent_start", ((e: { systemPromptOptions?: unknown }) => { parts.agents?.prompted(e.systemPromptOptions); try { parts.todos?.prompted(); } catch { /* it stays */ } }) as never);
  pi.on("tool_call", ((e: { toolCallId: string; parentToolCallId?: string }) => { parts.background?.called(e.toolCallId, e.parentToolCallId); }) as never);
  pi.on("agent_start", safe((_e, c) => { ctx = c; parts.agents?.began(); mail.working(true); if (!working) { working = true; at(); feed?.working(true); share?.sayState(); } tidy(); }));
  pi.on("agent_settled", safe((e, c) => {
    ctx = c;
    named();
    working = false;
    coming.clear();
    if (halted) mark({ what: "stop" });
    halted = false;
    if (e.aborted) ended = "stopped"; else if (ended !== "error") ended = "done";
    at();
    feed?.working(false);
    if (next.length > 0) goOn(); else { share?.sayState(); share?.sayWaits(); }
    share?.sayFacts();
    if (share) gone();
    try { parts.agents?.settled(e.aborted ? "stopped" : ended === "error" ? "failed" : "done"); } catch { /* the rest comes all the same */ }
    mail.working(false, e.aborted === true);
  }));
  pi.on("message_start", safe((e) => {
    const m = known(e.message);
    const from = m.role === "user" ? coming.take(textOf(m.content)) : undefined;
    if (from) mark({ what: "message", ...from });
    feed?.begin(m, from);
    if (m.role === "user") share?.sayWaits();
  }));
  pi.on("message_update", safe((e) => feed?.update(known(e.message), e.assistantMessageEvent as never)));
  pi.on("message_end", (e) => {
    try {
      const m = known(e.message);
      if (m.role === "assistant") ended = m.stopReason === "error" ? "error" : "done";
      feed?.end(m);
    } catch { /* as above; and nothing is given back, which would change the message */ }
  });
  pi.on("tool_execution_start", safe((e) => { if (!("parentToolCallId" in e) || !e.parentToolCallId) feed?.toolBegin(e.toolCallId); }));
  pi.on("tool_execution_update", safe((e) => feed?.toolUpdate(e.toolCallId, e.partialResult as Result)));
  pi.on("tool_execution_end", safe((e) => feed?.toolEnd(e.toolCallId, e.result as Result, e.isError, (e as { durationMs?: number }).durationMs)));
  // These give nothing back: that would change what pi does next.
  pi.on("turn_end", ((e: { message?: Message; toolResults?: { toolName?: unknown }[] }) => { try { parts.agents?.turned(e); } catch { /* as above */ } try { feed?.sync(); share?.sayFacts(); } catch { /* as above */ } try { mail.turn(e.message?.stopReason === "aborted"); } catch { /* it comes later */ } }) as never);

  // But for the to-do list, and a question that waits for a reply: a reminder that only the model sees, after a step or before it's done.
  pi.on("turn_end", ((e: never) => { try { return parts.todos?.turn(e); } catch { return undefined; } }) as never);
  pi.on("agent_before_settle", ((e: never) => { try { const owes = parts.agents?.settles(e); if (owes) return owes; } catch { /* as below */ } try { return parts.todos?.settles(e); } catch { return undefined; } }) as never);

  const room = safe(() => { const was = compacting; compacting = false; if (was && !working) at(); feed?.sync(); share?.sayFacts(); if (was) share?.sayState(); setTimeout(safe(() => { if (!compacting) held.release(); }), 100).unref?.(); });
  pi.on("session_before_compact", (e) => { try { summarized(e.preparation); } catch { /* it has the report */ } compacting = true; madeSince = Date.now(); making?.(); share?.sayState(); });
  pi.on("session_compact", (e) => { parts.todos?.shortened(); if (e.reason === "manual" && !working) ended = "done"; room(); });
  pi.on("session_compact_failed", room);
  pi.on("session_tree", safe((_e, c) => { feed?.again(); parts.todos?.begin(c, false); }));
  pi.on("model_select", safe((_e, c) => { ctx = c; status(); feed?.sync(); share?.sayFacts(); share?.sayCommands(); }));
  pi.on("thinking_level_select", safe((_e, c) => { ctx = c; feed?.sync(); share?.sayFacts(); share?.sayCommands(); }));
  pi.on("session_info_changed", safe((_e, c) => { ctx = c; share?.sayFacts(); status(); setTimeout(safe(named)); }));
  pi.on("ui_prompt_start", safe((e) => questions?.began(e.kind, e.title)));
  pi.on("ui_prompt_end", safe(() => questions?.ended()));
  // pi doesn't say when a command of the user's own ("!ls") is over, so it's looked for.
  pi.on("user_bash", () => {
    clearInterval(bashWatch);
    if (!share) return;
    let n = 0;
    bashWatch = setInterval(safe(() => { if (++n > 600 || !share) clearInterval(bashWatch); else if (!working) feed?.sync(); }), 1000);
    bashWatch.unref?.();
  });

  offerHic();
  gather(pi, base);
}
