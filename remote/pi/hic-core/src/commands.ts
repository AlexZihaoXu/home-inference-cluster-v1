// Slash commands from HIC, as if they were typed in pi: which there are, and what each does. pi's own commands aren't there for
// extensions, so those that make sense from afar are done here by the same means; the others are said to be only in pi.

import { upToNote } from "./files.ts";
import { hideSecrets } from "./secrets.ts";
import { oneLine, sizeOf, type Command } from "./protocol.ts";

/** Only what is needed of pi's model. */
export interface Model { id: string; name?: string; provider: string; reasoning?: boolean; thinkingLevelMap?: Record<string, unknown> }
/** What this needs from pi. `run` and `compact` resolve once pi has begun, with why not. */
export interface Pi<M extends Model = Model> {
  /** Commands of extensions, prompt templates and skills. */
  others: () => readonly { name: string; description?: string; source: string }[];
  model: () => M | undefined;
  models: () => readonly M[];
  /** HIC's provider. */
  ours?: () => string | undefined;
  level: () => string;
  setModel: (m: M) => Promise<boolean>;
  setLevel: (level: string) => void;
  rename: (name: string) => void;
  compact: (instructions: string | undefined) => Promise<string | undefined>;
  /** A new session, shared like this one. */
  renew: () => Promise<string | undefined>;
  /** Its packages, skills and settings are loaded again; the session goes on. */
  reload: () => Promise<string | undefined>;
  /** Gives pi a command of an extension. */
  run: (text: string) => void;
}
/** `why`: it wasn't done. */
export interface Ran { why?: string }

const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
/** The levels a model has, by pi's own rule. */
export function levelsOf(m: Model | undefined): string[] {
  if (!m) return LEVELS;
  if (!m.reasoning) return ["off"];
  return LEVELS.filter((l) => { const to = m.thinkingLevelMap?.[l]; return to !== null && (to !== undefined || (l !== "xhigh" && l !== "max")); });
}

/** pi's own that open something on its screen, or are for whoever sits there. With `true` something can come after them. */
const THERE: Record<string, boolean> = {
  settings: false, tree: false, "scoped-models": false, export: true, import: true, share: false, bug: true, copy: false, session: false, changelog: false, hotkeys: false,
  fork: false, clone: false, trust: false, login: true, logout: true, resume: false, quit: false,
  // Of extensions that come with pi.
  mcp: true, llama: true,
};
/** Ours, which need pi's screen, or would end the sharing. */
const OURS = new Set(["remote-control", "remote-control-off", "hic", "ps"]);
const DONE = ["compact", "thinking", "model", "name", "new", "reload"];

/** Models: someone with keys for a few large providers has hundreds. */
const MOST = 200, MODELS = 1000, MODEL_BYTES = 100_000, BYTES = 150_000;
const parse = (text: string): { name: string; rest: string } | undefined => { const m = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(text.trim()); return m ? { name: m[1]!, rest: (m[2] ?? "").trim() } : undefined; };

export class Commands<M extends Model = Model> {
  private readonly pi: Pi<M>;
  constructor(pi: Pi<M>) { this.pi = pi; }

  /** One of pi's own comes first, as in pi, and then a command of an extension. */
  private other(name: string) { return DONE.includes(name) || Object.hasOwn(THERE, name) || OURS.has(name) ? undefined : this.pi.others().find((c) => c.name === name); }

  /** What the page suggests. */
  list(secrets: readonly string[] = []): Command[] {
    const say = (s: string | undefined, most: number) => oneLine(hideSecrets((s ?? "").slice(0, 2000), secrets), most);
    const now = this.pi.model(), models = this.models(say);
    const out: Command[] = [
      { name: "compact", kind: "pi", about: "Summarize the conversation to make room", takes: "what to keep" },
      { name: "thinking", kind: "pi", about: "How much the model thinks", takes: "level", needs: true, now: this.pi.level(), options: levelsOf(now).map((value) => ({ value })) },
      { name: "model", kind: "pi", about: "Choose another model", takes: "model", needs: true, ...(now ? { now: `${now.provider}/${now.id}` } : {}), options: models },
      { name: "name", kind: "pi", about: "Give this session a name", takes: "name", needs: true },
      { name: "new", kind: "pi", about: "Start a new session, with remote control too" },
      { name: "reload", kind: "pi", about: "Load skills, extensions and settings again" },
    ];
    const seen = new Set<string>();
    for (const c of this.pi.others()) {
      if (out.length >= MOST || seen.has(c.name) || !this.other(c.name) || !/^[^\s\p{C}]{1,100}$/u.test(c.name)) continue;
      seen.add(c.name);
      out.push({ name: c.name, kind: c.source === "skill" ? "skill" : c.source === "prompt" ? "prompt" : "extension", about: say(c.description, 160) });
    }
    // One message has to hold all of it.
    while (sizeOf(out) > BYTES && out.length > DONE.length) out.pop();
    return out;
  }

  /** HIC's own come first, then the one in use: an older server only takes 200, and one message has to hold them all. */
  private models(say: (s: string | undefined, most: number) => string): { value: string; label: string }[] {
    const now = this.pi.model(), ours = this.pi.ours?.(), all = this.pi.models();
    const place = (m: M) => (ours !== undefined && m.provider === ours ? 0 : now && m.provider === now.provider && m.id === now.id ? 1 : 2);
    const out = [0, 1, 2].flatMap((p) => all.filter((m) => place(m) === p)).slice(0, MODELS).map((m) => ({ value: `${m.provider}/${m.id}`, label: say(m.name || m.id, 100) }));
    let bytes = 0;
    const end = out.findIndex((o) => (bytes += sizeOf(o) + 1) > MODEL_BYTES);
    return end < 0 ? out : out.slice(0, end);
  }

  /** Does it, if it's a command. Undefined: it's a message, also "/home/me/x is broken", as in pi. */
  run(text: string): Promise<Ran> | undefined {
    const { name = "", rest = "", what } = this.sort(text);
    if (what === "message") return undefined;
    if (what === "inpi") return Promise.resolve({ why: "inpi" });
    if (what === "own") return this.own(name, rest).then((why) => (why ? { why } : {}), () => ({ why: "failed" }));
    this.pi.run(`/${name}${rest ? ` ${rest}` : ""}`);
    return Promise.resolve({});
  }
  private sort(text: string): { what: "message" | "inpi" | "own" | "extension"; name?: string; rest?: string } {
    const c = text.startsWith("/") ? parse(text) : undefined;
    if (!c) return { what: "message" };
    if (OURS.has(c.name) || (Object.hasOwn(THERE, c.name) && (!c.rest || THERE[c.name]))) return { what: "inpi" };
    // Nothing can come after these, in pi either.
    if ((c.name === "new" || c.name === "reload") && c.rest) return { what: "message" };
    return { ...c, what: DONE.includes(c.name) ? "own" : this.other(c.name)?.source === "extension" ? "extension" : "message" };
  }
  /** Whether files can go along: with a message, also one with a skill. A prompt template may leave out what stands after it, where they're named. */
  takesFiles(text: string): boolean { const w = this.written(text); return w ? w.skill !== undefined : this.sort(text).what === "message"; }

  /** A skill or a prompt template: a message that pi writes out. */
  written(text: string): { text: string; skill?: string } | undefined {
    const c = text.startsWith("/") ? parse(text) : undefined, found = c && this.other(c.name);
    if (!c || !found || found.source === "extension") return undefined;
    return { text: `/${c.name}${c.rest ? ` ${c.rest}` : ""}`, ...(found.source === "skill" ? { skill: c.name.replace(/^skill:/, "") } : {}) };
  }

  private async own(name: string, rest: string): Promise<string | undefined> {
    switch (name) {
      case "compact": return this.pi.compact(rest || undefined);
      case "new": return this.pi.renew();
      case "reload": return this.pi.reload();
      case "name": { const to = oneLine(rest, 100); if (!to) return "noname"; this.pi.rename(to); return undefined; }
      case "thinking": {
        const level = rest.toLowerCase();
        if (!levelsOf(this.pi.model()).includes(level)) return "level";
        this.pi.setLevel(level);
        return undefined;
      }
      default: {
        const want = rest.toLowerCase(), all = this.pi.models();
        const by = (f: (m: M) => string) => { const found = all.filter((m) => f(m).toLowerCase() === want); return found.length === 1 ? found[0] : undefined; };
        const m = want ? (by((x) => `${x.provider}/${x.id}`) ?? by((x) => x.id)) : undefined;
        if (!m) return "nomodel";
        return (await this.pi.setModel(m)) ? undefined : "nokey";
      }
    }
  }
}

/** What pi needs to suggest something while one types; only what is used of it. */
export interface Suggests {
  triggerCharacters?: string[];
  getSuggestions(lines: string[], line: number, column: number, options: unknown): Promise<{ items: { value: string; label: string; description?: string }[]; prefix: string } | null>;
  applyCompletion(...a: unknown[]): unknown;
  shouldTriggerFileCompletion?(...a: unknown[]): boolean;
}
/** After "/model " in pi, HIC's models have their whole name, with the provider: as people type it, and as it's called on HIC's page.
 * (Without a description, as pi cuts the name off when there is one.) */
export const wholeNames = (pis: Suggests, provider: string): Suggests => ({
  ...(pis.triggerCharacters ? { triggerCharacters: pis.triggerCharacters } : {}),
  async getSuggestions(lines, line, column, options) {
    const all = await pis.getSuggestions(lines, line, column, options);
    if (!all || !(lines[line] ?? "").slice(0, column).startsWith("/model ")) return all;
    return { ...all, items: all.items.map((i) => { if (!i.value.startsWith(`${provider}/`)) return i; const { description: _, ...rest } = i; return { ...rest, label: i.value }; }) };
  },
  applyCompletion: (...a) => pis.applyCompletion(...a),
  ...(pis.shouldTriggerFileCompletion ? { shouldTriggerFileCompletion: (...a: unknown[]) => pis.shouldTriggerFileCompletion!(...a) } : {}),
});

/** `files`: names of those that came along (Mark in items.ts). */
interface Sent { text: string; typed?: string; skill?: string; files?: string[] }
/** Messages from HIC that pi has, until it begins with them: only the text tells which one it is. */
export class Coming<W = unknown> {
  private readonly all: (Sent & { whole?: W })[] = [];
  /** `whole`: what it takes to send it again. */
  add(m: Sent & { whole?: W }): void { this.all.push(m); if (this.all.length > 50) this.all.shift(); }
  clear(): void { this.all.length = 0; }
  /** Those that pi hasn't begun with, the oldest first. */
  unread(): { text: string; skill?: string; whole: W }[] { return this.all.flatMap(({ text, skill, whole }) => (whole === undefined ? [] : [{ text, ...(skill === undefined ? {} : { skill }), whole }])); }
  /** What they were sent as. */
  waits(): W[] { return this.all.flatMap(({ whole }) => (whole === undefined ? [] : [whole])); }
  /** pi begins with a message. The one from HIC that it is; of a prompt template nobody knows what pi made of it. */
  take(said: string): Pick<Sent, "typed" | "files"> | undefined {
    const text = upToNote(said).trim();
    let i = this.all.findIndex((m) => m.typed === undefined && m.text === text);
    if (i < 0) i = this.all.findIndex((m) => m.skill !== undefined && text.startsWith(`<skill name="${m.skill}"`));
    if (i < 0) i = this.all.findIndex((m) => m.typed !== undefined && m.skill === undefined);
    const [m] = i < 0 ? [] : this.all.splice(i, 1);
    return m && { ...(m.typed === undefined ? {} : { typed: m.typed }), ...(m.files ? { files: m.files } : {}) };
  }
}
