// Kinds of helpers, from files that people write: ~/.pi/agent/agents/*.md, as other packages for pi read them too. Those of a project
// (.pi/agents/) come from whoever wrote the project, so they're only used once the user has agreed to them as they are.

import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_DIR_NAME, parseFrontmatter } from "@earendil-works/pi-coding-agent";
import { oneLine } from "./protocol.ts";

export interface Kind { name: string; about: string; /** Undefined: all that a helper can have. */ tools?: string[]; model?: string; thinking?: string; text: string }

const FILES = 50, SIZE = 64 * 1024;
const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

const words = (v: unknown): string[] => (Array.isArray(v) ? v : typeof v === "string" ? v.split(",") : []).filter((x): x is string => typeof x === "string").map((x) => x.trim()).filter(Boolean);

/** One file; undefined if it isn't one of a helper. Fields that we don't know are left alone. */
export function readKind(file: string, name: string): Kind | undefined {
  try {
    const { frontmatter: f, body } = parseFrontmatter<Record<string, unknown>>(file);
    // A model may have how much it thinks behind it: "provider/model:high".
    const [, model, level] = /^(.*?)(?::([a-z]+))?$/.exec(typeof f.model === "string" ? f.model.trim() : "") ?? [], known = LEVELS.includes(level ?? "");
    const thinking = typeof f.thinking === "string" && LEVELS.includes(f.thinking.trim()) ? f.thinking.trim() : known ? level : undefined;
    const called = oneLine(f.name, 60) || name, about = oneLine(f.description, 200);
    if (!about && !body.trim()) return undefined;
    return {
      name: called, about, text: body.trim(), ...(f.tools === undefined || f.tools === null ? {} : { tools: words(f.tools) }),
      ...(model ? { model: known || !level ? model : `${model}:${level}` } : {}), ...(thinking ? { thinking } : {}),
    };
  } catch { return undefined; }
}
export interface Found { kinds: Kind[]; /** Of all that is in the files. */ hash: string }
export function readKinds(dir: string): Found {
  const kinds: Kind[] = [], hash = createHash("sha256");
  let names: string[] = [];
  try { names = readdirSync(dir).filter((n) => n.endsWith(".md")).sort().slice(0, FILES); } catch { /* there is none */ }
  for (const n of names) {
    try {
      const path = join(dir, n);
      if (!statSync(path).isFile() || statSync(path).size > SIZE) continue;
      const text = readFileSync(path, "utf8"), kind = readKind(text, n.slice(0, -3));
      hash.update(JSON.stringify([n, text]));
      if (kind && !kinds.some((k) => k.name.toLowerCase() === kind.name.toLowerCase())) kinds.push(kind);
    } catch { /* can't be read */ }
  }
  return { kinds, hash: hash.digest("hex") };
}

export interface KindsOptions {
  agentDir: string;
  /** Whether the user agreed to a project's files, as they are; and that they did. */
  agreed: (folder: string, hash: string) => boolean;
  agree: (folder: string, hash: string) => void;
}
export interface Place { folder: string; /** pi itself takes what is in the project's .pi. */ trusted: boolean; /** Asks the user; undefined without a screen. */ ask?: ((names: string[]) => Promise<boolean>) | undefined }

export class Kinds {
  private readonly o: KindsOptions;
  constructor(o: KindsOptions) { this.o = o; }
  private users(): Kind[] { return readKinds(join(this.o.agentDir, "agents")).kinds; }
  private projects(p: Place): Found { return p.trusted && p.ask ? readKinds(join(p.folder, CONFIG_DIR_NAME, "agents")) : { kinds: [], hash: "" }; }

  /** Those that can be used without a question: the user's own come first. */
  list(p: Place): Kind[] {
    const own = this.users(), more = this.projects(p);
    return more.kinds.length > 0 && this.o.agreed(p.folder, more.hash) ? [...own, ...more.kinds.filter((k) => !is(own, k.name))] : own;
  }
  /** One by its name. A project's is asked for, once for all of its files as they are now. */
  async find(name: string, p: Place): Promise<Kind | "no" | undefined> {
    const known = is(this.list(p), name);
    if (known) return known;
    const more = this.projects(p), kind = is(more.kinds, name);
    if (!kind) return undefined;
    if (!(await p.ask!(more.kinds.map((k) => k.name)))) return "no";
    // They may have been changed while the question was open.
    if (this.projects(p).hash !== more.hash) return "no";
    try { this.o.agree(p.folder, more.hash); } catch { /* it's asked again */ }
    return kind;
  }
}
const is = (all: readonly Kind[], name: string) => all.find((k) => k.name.toLowerCase() === name.trim().toLowerCase());
