// Takes HIC out of pi: what the setup script put into pi's files, this package and its extras. First a plan, which changes nothing and is
// what people see; then the same plan is carried out. For /hic remove and for remove.mjs, with nothing of pi's in it.

import { chmodSync, existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { member, parse, say, take, type Node } from "./json.ts";
import { Computer } from "./computer.ts";
import { clearFiles } from "./files.ts";
import { clearLogs } from "./programs.ts";

/** Beside package.json, from the setup script: which provider in pi's settings is HIC, and where it is. */
export interface Setup { provider: string; address: string }
export function readSetup(folder: string): Setup | undefined {
  try {
    const o = JSON.parse(readFileSync(join(folder, "hic.json"), "utf8")) as Partial<Setup>;
    const url = new URL(String(o.address));
    if (typeof o.provider !== "string" || !o.provider || (url.protocol !== "https:" && url.protocol !== "http:")) return undefined;
    return { provider: o.provider, address: url.origin };
  } catch { return undefined; }
}
/** It has a folder of its own, which was the package's too before 1.25.0: so a pi that is still open with that one and a new one know the same. */
export const stateFile = (agentDir: string): string => join(agentDir, "hic", "state.json");

export interface PlanFile {
  path: string; short: string;
  /** What of ours is in it; `plugin` is what of that belongs to sharing. */
  what: string[]; plugin?: string[];
  /** Why it has to be done by hand: comments, or something else that isn't plain JSON. */
  byHand?: string;
}
export interface Plan {
  agentDir: string; setup: Setup | undefined; files: PlanFile[];
  /** Older copies of auth.json with a key of ours, which the setup script made. */
  copies: string[];
  folder: { path: string; short: string; stays: boolean };
  /** The folders of the extras, in pi's own. */
  extras: { path: string; short: string }[];
  /** Where an entry of `packages` that is ours leads. */
  packages: string[];
  /** How pi-web-access is called in the settings, if it's there. */
  webAccess: string;
  /** Another agent on this computer with the same key. */
  alsoIn: string;
}
export type What = "all" | "plugin";

/** The other packages of HIC, each in a folder beside this one, and what three of all were called before 1.25.0. */
const EXTRAS = ["hic-background-tasks", "hic-subagents", "hic-todos", "hic-artifacts", "hic-notify", "hic-cron"], OLD = ["hic", "hic-background", "hic-agents"];
/** What all of them consist of, now or in a version before; anything else in their folders isn't ours to delete. */
const OURS = [
  "package.json", "hic.json", "remove.mjs", "README.md", "skills/hic/SKILL.md", "skills/subagents/SKILL.md", "skills/helpers/SKILL.md", "skills/hic-knowledge/SKILL.md", "skills/artifacts/SKILL.md", "skills/background-commands/SKILL.md", "skills/background-commands/monitor.md", "skills/scheduled-jobs/SKILL.md", "state.json",
  ...["agent", "agents", "artifacts", "ask", "background", "beside", "browse", "commands", "computer", "cron", "feed", "files", "find", "flows", "follow", "footer", "from", "glide", "helpers", "hub", "ignore", "index", "items", "jobs", "json", "limit", "link", "load", "look", "looks", "mailbox", "merge", "message", "models", "monitor", "named", "notify", "outage", "part", "pattern", "permission", "programs", "protocol", "provider", "ps", "questions", "remove", "runs", "sandbox", "search", "secrets", "share", "tell", "threads", "times", "todo", "tree", "treeview", "view", "waiting", "wake", "watch", "workflow"].map((n) => `src/${n}.ts`),
];

/** Folders with pages, any number: all Markdown in them is ours. */
const AREAS = ["basics", "chat", "pi", "api", "account", "problems"].map((a) => join("skills", "hic-knowledge", a));
/** From the inside out. */
const FOLDERS = ["src", ...AREAS, ...["hic", "hic-knowledge", "subagents", "helpers", "artifacts", "background-commands", "scheduled-jobs"].map((s) => join("skills", s)), "skills"];

const real = (p: string): string => { try { return realpathSync(p); } catch { return resolve(p); } };
const same = (a: string, b: string): boolean => (process.platform === "win32" ? real(a).toLowerCase() === real(b).toLowerCase() : real(a) === real(b));
export const short = (p: string, home = homedir()): string => (p === home || p.startsWith(home + sep) ? `~${p.slice(home.length)}` : p);
const read = (p: string): string | undefined => { try { return readFileSync(p, "utf8"); } catch { return undefined; } };

/** Whether an extra is or was in this folder. One that only has its name is somebody else's. */
function isExtra(p: string): boolean {
  if (!existsSync(p)) return true;
  try { return (JSON.parse(readFileSync(join(p, "package.json"), "utf8")) as { name?: unknown }).name === basename(p); } catch { return false; }
}
/** Whether an entry of `packages` is a package in one of these folders. */
function isUs(source: string, agentDir: string, folders: readonly string[]): boolean {
  if (/^(?:npm|git|https?|ssh):/.test(source) || source === "") return false;
  const p = source === "~" || /^~[\\/]/.test(source) ? join(homedir(), source.slice(1)) : source;
  return folders.some((f) => same(isAbsolute(p) ? p : resolve(agentDir, p), f));
}
const sourceOf = (t: string, n: Node): string => say(t, n) || say(t, member(n, "source"));

/** A file's text without what is ours, and what that was. `loose` only finds it. */
function strip(name: string, t: string, id: string, what: What, agentDir: string, folders: readonly string[], loose = false): { text: string; found: string[]; plugin: string[] } {
  const found: string[] = [], plugin: string[] = [];
  const top = parse(t, loose), ofUs = (s: string) => id !== "" && s.startsWith(`${id}/`);
  const cut = (path: string[], which: (key: string, value: Node, t: string) => boolean, clean = false) => { if (!loose) t = take(t, path, which, clean); };
  if (name === "settings.json") {
    const entries = member(top, "packages")?.members.filter((m) => isUs(sourceOf(t, m.value), agentDir, folders)).length ?? 0;
    if (entries > 0) {
      plugin.push(entries === 1 ? "the entry of this package" : "the entries of this package and its extras");
      cut(["packages"], (_, v, now) => isUs(sourceOf(now, v), agentDir, folders), true);
    }
    if (what === "all" && id) {
      if (say(t, member(parse(t, loose), "defaultProvider")) === id) { found.push("the default model"); cut([], (k) => k === "defaultProvider" || k === "defaultModel"); }
      let more = 0;
      const some = (path: string[], which: (m: Node["members"][number]) => boolean) => { const n = member(parse(t, loose), ...path)?.members.filter(which).length ?? 0; more += n; return n > 0; };
      if (some(["enabledModels"], (m) => ofUs(say(t, m.value)))) cut(["enabledModels"], (_, v, now) => ofUs(say(now, v)), true);
      for (const path of [["modelThinkingLevels"], ["compaction", "modelOverrides"]]) if (some(path, (m) => ofUs(m.key))) cut(path, (k) => ofUs(k), true);
      if (more > 0) found.push("choices for its models");
    }
  } else if (what === "all" && id && name === "models.json") {
    const ours = member(top, "providers", id);
    if (ours) {
      const n = member(ours, "models")?.members.length ?? 0;
      found.push(n > 0 ? `its ${n === 1 ? "model" : `${n} models`}` : "its provider");
      cut(["providers"], (k) => k === id);
    }
  } else if (what === "all" && id && name === "auth.json" && member(top, id)) {
    found.push("your API key");
    cut([], (k) => k === id);
  }
  return { text: t, found: [...plugin, ...found], plugin };
}

const NAMES = ["settings.json", "models.json", "auth.json"];
const COPY = /^(?:auth|models|settings)\.json\.backup-\d{8}-\d{6}$/;

export function makePlan(agentDir: string, folder: string): Plan {
  const setup = readSetup(folder), id = setup?.provider ?? "";
  const files: PlanFile[] = [];
  // Beside this one is where they are when somebody works on them.
  const extras = [...new Set([agentDir, dirname(folder)])].flatMap((d) => [...EXTRAS, ...OLD].map((n) => join(d, n))).filter(isExtra), packages = [folder, ...extras];
  let webAccess = "", key = "";
  for (const name of NAMES) {
    const path = join(agentDir, name), t = read(path);
    if (t === undefined) continue;
    let byHand: string | undefined, r: ReturnType<typeof strip>;
    try { r = strip(name, t, id, "all", agentDir, packages); } catch {
      byHand = "has comments";
      try { r = strip(name, t, id, "all", agentDir, packages, true); } catch { if (!(id && t.includes(id)) && name !== "settings.json") continue; r = { text: t, found: ["what is about HIC"], plugin: name === "settings.json" ? ["the entry of this package"] : [] }; }
    }
    try {
      const top = parse(t, true);
      if (name === "settings.json") webAccess = (member(top, "packages")?.members ?? []).map((m) => sourceOf(t, m.value)).find((s) => /(?:^|[/:\\])pi-web-access(?:[@#/\\.]|$)/.test(s)) ?? "";
      if (name === "auth.json" && id) key = say(t, member(top, id, "key"));
    } catch { /* said above */ }
    if (r.found.length > 0) files.push({ path, short: short(path), what: r.found, ...(r.plugin.length > 0 ? { plugin: r.plugin } : {}), ...(byHand ? { byHand } : {}) });
  }
  let copies: string[] = [];
  try {
    copies = readdirSync(agentDir).filter((n) => COPY.test(n)).sort().map((n) => join(agentDir, n)).filter((p) => {
      const t = read(p) ?? "";
      if (key && t.includes(key)) return true;
      try { return basename(p).startsWith("auth.") && id !== "" && say(t, member(parse(t, true), id, "key")) !== ""; } catch { return false; }
    });
  } catch { /* no folder, no copies */ }
  // Only a folder in pi's own is one the setup script made; anywhere else it may be somebody's work.
  const inside = real(folder).startsWith(real(agentDir) + sep);
  const other = join(homedir(), ".local", "share", "opencode", `${id}.key`);
  return { agentDir, setup, files, copies, folder: { path: folder, short: short(folder), stays: !inside }, extras: extras.filter((p) => dirname(p) === agentDir && existsSync(p)).map((p) => ({ path: p, short: short(p) })), packages, webAccess, alsoIn: key && read(other)?.trim() === key ? "opencode" : "" };
}

/** Whole, then in one step into its place, with the rights the old one had. A link stays a link. */
export function replace(path: string, text: string): void {
  let at = path;
  for (let i = 0; i < 20 && lstatSync(at).isSymbolicLink(); i++) at = resolve(dirname(at), readlinkSync(at));
  const beside = `${at}.hic-${process.pid}`, mode = statSync(at).mode & 0o777;
  try {
    writeFileSync(beside, text, { mode, flag: "wx" });
    try { chmodSync(beside, mode); } catch { /* Windows */ }
    renameSync(beside, at);
  } catch (e) { rmSync(beside, { force: true }); throw e; }
}

const isLink = (p: string): boolean => { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } };
/** The link, never what it leads to. (On Windows one to a folder is taken away like a folder.) */
function unlink(p: string): void { try { unlinkSync(p); } catch (e) { if (process.platform !== "win32") throw e; rmdirSync(p); } }

const DAYS = 3 * 86_400_000;
/** An update from before 1.25.0 leaves a package.json without anything to load, and hic.json, in the folder `hic`, for a pi that was open with the package of then: it looks
 * for them. After some days there is none any more. */
export function clearFormer(agentDir: string, olderMs = DAYS): void {
  const at = join(agentDir, "hic"), p = join(at, "package.json");
  try {
    if (isLink(at) || existsSync(join(at, "src", "index.ts"))) return;
    if ((JSON.parse(readFileSync(p, "utf8")) as { name?: unknown }).name !== "hic" || Date.now() - statSync(p).mtimeMs < olderMs) return;
    for (const f of [join(at, "hic.json"), p]) rmSync(f, { force: true });
  } catch { /* it isn't there */ }
}

/** Only what the setup script put there. Where a link leads is somebody else's: it's not looked into. */
function removeFolder(folder: string): void {
  if (isLink(folder)) { unlink(folder); return; }
  if (!existsSync(folder)) return;
  const linked = [...FOLDERS].reverse().filter((d) => isLink(join(folder, d)));
  for (const d of linked) if (isLink(join(folder, d))) unlink(join(folder, d));
  for (const f of OURS) if (!linked.some((d) => f.startsWith(`${d.replaceAll("\\", "/")}/`))) rmSync(join(folder, f), { force: true });
  for (const d of AREAS) if (existsSync(join(folder, d))) for (const f of readdirSync(join(folder, d))) if (f.endsWith(".md")) rmSync(join(folder, d, f), { force: true });
  for (const d of [...FOLDERS, ""]) { const p = join(folder, d); if (existsSync(p) && readdirSync(p).length === 0) rmdirSync(p); }
}

/** Tells the server that this computer is gone, so that its rows go too. It works without. */
export async function tellServer(plan: Plan, ms = 3000): Promise<boolean> {
  const t = read(join(plan.agentDir, "auth.json"));
  const kept = read(stateFile(plan.agentDir));
  if (!plan.setup || !t || !kept) return false;
  try {
    const key = say(t, member(parse(t, true), plan.setup.provider, "key")), device = new Computer(stateFile(plan.agentDir)).device();
    if (!key || !device) return false;
    const r = await fetch(`${plan.setup.address}/v1/remote/device?id=${encodeURIComponent(device)}`, { method: "DELETE", headers: { authorization: `Bearer ${key}` }, redirect: "error", signal: AbortSignal.timeout(ms) });
    return r.ok;
  } catch { return false; }
}

/** Does it. What went wrong is the result, for people; what worked stays done, and it can be run again. */
export function carryOut(plan: Plan, what: What, copies: boolean): string[] {
  const problems: string[] = [], why = (e: unknown) => String((e as NodeJS.ErrnoException)?.code ?? (e as Error)?.message ?? e);
  for (const f of plan.files) {
    if (f.byHand || (what === "plugin" && !f.plugin)) continue;
    try {
      // Read again: pi or somebody else may have written it since.
      const t = readFileSync(f.path, "utf8"), next = strip(basename(f.path), t, plan.setup?.provider ?? "", what, plan.agentDir, plan.packages).text;
      if (next !== t) replace(f.path, next);
    } catch (e) { problems.push(`${f.short} couldn't be changed (${why(e)})`); }
  }
  if (what === "all" && copies) for (const c of plan.copies) try { rmSync(c); } catch (e) { problems.push(`${short(c)} couldn't be deleted (${why(e)})`); }
  // The packages stay if something went wrong, to try again, and this one is the last to go.
  if (problems.length > 0) return problems;
  clearLogs(-1);
  clearFiles(-1);
  for (const x of plan.extras) try { removeFolder(x.path); } catch (e) { problems.push(`${x.short} couldn't be deleted (${why(e)})`); }
  if (problems.length > 0) return problems;
  try {
    const state = stateFile(plan.agentDir), beside = dirname(state), own = join(plan.agentDir, "hic-core");
    if (!plan.folder.stays) removeFolder(plan.folder.path);
    // If our folder in pi's is a link, that is what goes, and not what is behind it.
    for (const at of [own, beside]) if (isLink(at)) unlink(at);
    rmSync(state, { force: true });
    if (existsSync(beside) && readdirSync(beside).length === 0) rmdirSync(beside);
  } catch (e) { problems.push(`${plan.folder.short} couldn't be deleted (${why(e)})`); }
  return problems;
}
