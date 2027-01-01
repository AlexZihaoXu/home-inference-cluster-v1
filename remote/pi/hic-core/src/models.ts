// HIC's models in pi are those that HIC has: which ones there are, their names, how long a conversation may be, how they can think, what
// they see and cost. models.json has what was right when pi was set up, and all of it can change, also while pi works. So HIC is asked
// now and then. What is new goes into our part of models.json, where pi and its subagents find it also when HIC can't be reached,
// and into the model that is in use.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { member, parse, say } from "./json.ts";
import { replace } from "./remove.ts";

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
type Json = Record<string, unknown>;
/** pi's own, in use or in its registry. */
interface Model { id: string; provider: string }
export interface Registry { find(provider: string, id: string): object | undefined; refresh(o: { allowNetwork: boolean; providers: string[] }): Promise<unknown>; getError(): string | undefined }

const EVERY = 3 * 60_000, LOOK = 10_000;
/** What is taken over, and nothing else: in an entry of models.json headers could run commands. */
const FIELDS = ["name", "reasoning", "thinkingLevelMap", "input", "contextWindow", "maxTokens", "cost", "compat"] as const;
const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"], COSTS = ["input", "output", "cacheRead", "cacheWrite"];

const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const count = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0;

/** The models of an answer; undefined if anything in it isn't as it should be, since one wrong entry would cost pi all of models.json. */
export function modelsOf(answer: unknown): Json[] | undefined {
  const provider = isObject(answer) && isObject(answer.providers) ? Object.values(answer.providers)[0] : undefined;
  const list = isObject(provider) && Array.isArray(provider.models) ? (provider.models as unknown[]) : [];
  const out: Json[] = [];
  for (const m of list) {
    if (!isObject(m)) return undefined;
    const { id, name, reasoning, thinkingLevelMap: levels, input, contextWindow, maxTokens, cost } = m;
    if (typeof id !== "string" || !id || typeof name !== "string" || !name || typeof reasoning !== "boolean" || out.some((o) => o.id === id)) return undefined;
    if (!count(contextWindow) || contextWindow < 1024 || !count(maxTokens)) return undefined;
    if (!Array.isArray(input) || input.length === 0 || !input.every((i) => i === "text" || i === "image")) return undefined;
    if (!isObject(cost) || !COSTS.every((c) => typeof cost[c] === "number" && cost[c] >= 0)) return undefined;
    if (levels !== undefined && (!isObject(levels) || !Object.entries(levels).every(([l, v]) => LEVELS.includes(l) && (v === null || typeof v === "string")))) return undefined;
    // In the order of the setup script, so that it finds nothing to change.
    out.push({ id, name, reasoning, ...(levels ? { thinkingLevelMap: levels } : {}), input, contextWindow, maxTokens, cost: Object.fromEntries(COSTS.map((c) => [c, cost[c]])) });
  }
  return out.length ? out : undefined;
}

export interface ModelsOptions {
  address: string; provider: string; agentDir: string;
  key: () => Promise<string | undefined>;
  registry: () => Registry | undefined;
  changed: () => void;
  every?: number; fetch?: Fetch;
}

export class Models {
  private at: number | undefined;
  /** What HIC said last, by id. */
  private known = new Map<string, Json>();
  /** Whether pi's registry has that too. */
  private filed = false;
  /** pi couldn't read what was written here: it isn't tried again. */
  private stuck = false;
  private readonly o: ModelsOptions;
  constructor(o: ModelsOptions) { this.o = o; }

  /** Puts what is known into the model in use, and asks if that is long ago; while another provider's is in use, only once. Resolves when that is done; never fails. */
  async fit(model: Model | undefined): Promise<void> {
    const ours = model?.provider === this.o.provider ? model : undefined;
    if (ours) this.put(ours);
    if (this.at !== undefined && (!ours || Date.now() - this.at < (this.o.every ?? EVERY))) return;
    this.at = Date.now();
    try {
      const key = await this.o.key();
      if (!key) return;
      const list = await this.ask(key, this.named());
      if (!list) return;
      this.known = new Map(list.map((m) => [m.id as string, m]));
      // One that has another id now: the earlier one works on, for who uses it.
      if (ours && !this.known.has(ours.id)) { const was = (await this.ask(key, [ours.id]))?.find((m) => m.id === ours.id); if (was) this.known.set(ours.id, was); }
      await this.file(list);
      if (ours) this.put(ours);
    } catch { /* what is known stays */ }
  }

  /** `also`: ids from before that are wanted too, if HIC still knows them. */
  private async ask(key: string, also: readonly string[]): Promise<Json[] | undefined> {
    const q = new URLSearchParams([["provider", "host"], ...also.map((id): [string, string] => ["also", id])]);
    const r = await (this.o.fetch ?? fetch)(`${this.o.address}/v1/setup/pi?${q}`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(LOOK), redirect: "error" });
    return r.ok ? modelsOf(await r.json()) : undefined;
  }

  // ---- models.json ----

  private get path(): string { return join(this.o.agentDir, "models.json"); }

  /** Our models in the file, and where they stand in it. Undefined: there are none, or there is a comment between them. */
  private inFile(): { text: string; from: number; to: number; models: Json[] } | undefined {
    try {
      const text = readFileSync(this.path, "utf8"), at = member(parse(text, true), "providers", this.o.provider, "models");
      if (at?.type !== "list") return undefined;
      const models = (JSON.parse(text.slice(at.from, at.to)) as unknown[]).filter(isObject);
      return models.length ? { text, from: at.from, to: at.to, models } : undefined;
    } catch { return undefined; }
  }

  /** Those of them that pi's settings name. They stay: without its first model pi would begin with one of somebody else. */
  private named(): string[] {
    const ids = (this.inFile()?.models ?? []).map((m) => m.id).filter((id) => typeof id === "string");
    try {
      const t = readFileSync(join(this.o.agentDir, "settings.json"), "utf8"), top = parse(t, true);
      const first = say(t, member(top, "defaultProvider")) === this.o.provider ? say(t, member(top, "defaultModel")) : "";
      return ids.filter((id) => id === first || t.includes(JSON.stringify(`${this.o.provider}/${id}`).slice(1, -1)));
    } catch { return []; }
  }

  private async file(list: readonly Json[]): Promise<void> {
    const registry = this.o.registry(), named = this.named(), was = this.inFile();
    this.filed = false;
    if (!registry || !was || this.stuck) return;
    // How to talk to HIC belongs to this pi and its setup, and is the same for all.
    const compat = (id: unknown) => (was.models.find((m) => m.id === id) ?? was.models[0])!.compat;
    const next = list.map((m) => { const c = compat(m.id); return c === undefined ? { ...m } : { ...m, compat: c }; });
    for (const m of was.models) if (named.includes(m.id as string) && !list.some((x) => x.id === m.id)) next.push(m as (typeof next)[number]);
    if (!same(next, was.models)) {
      const indent = /[^\S\r\n]*$/.exec(was.text.slice(0, was.from).replace(/\S[^\r\n]*$/, ""))![0], end = was.text.includes("\r\n") ? "\r\n" : "\n";
      replace(this.path, was.text.slice(0, was.from) + JSON.stringify(next, null, 2).replaceAll("\n", end + indent) + was.text.slice(was.to));
      const read = () => registry.refresh({ allowNetwork: false, providers: [this.o.provider] }), before = registry.getError();
      await read();
      if (!before && registry.getError()?.includes("models.json")) {
        this.stuck = true;
        replace(this.path, was.text);
        await read();
        return;
      }
      this.o.changed();
    } else if (list.some((m) => !registry.find(this.o.provider, m.id as string))) await registry.refresh({ allowNetwork: false, providers: [this.o.provider] }); // another pi wrote it
    this.filed = true;
  }

  // ---- the model in use ----

  /** pi reads it each time, so it changes at once. As the registry has it, with what the user set for it in models.json. */
  private put(model: Model): void {
    const said = this.known.get(model.id);
    if (!said) return;
    const next = ((this.filed && this.o.registry()?.find(model.provider, model.id)) || said) as Json, now = model as unknown as Json;
    const other = FIELDS.filter((f) => !same(now[f], next[f]) && !(f === "compat" && next === said));
    if (other.length === 0) return;
    try { for (const f of other) { if (next[f] === undefined) delete now[f]; else now[f] = next[f]; } this.o.changed(); } catch { /* a model that can't be changed */ }
  }
}
