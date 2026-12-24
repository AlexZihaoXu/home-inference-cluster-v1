// Words and numbers of the nodes' pages. The settings come from the node itself; here is how each is said in plain words. One
// that isn't here shows the node's own description, under Advanced.

import type { ComputeNode, EngineOption, EngineValues, NodeState, SettingValue } from "@/lib/api";

export const STATES: Record<NodeState, { text: string; tone: "good" | "busy" | "bad" | "off" }> = {
  checking: { text: "Checking", tone: "off" },
  ready: { text: "Ready", tone: "good" },
  web: { text: "Ready", tone: "good" },
  loading: { text: "Loading the model", tone: "busy" },
  finishing: { text: "Finishing replies", tone: "busy" },
  stopped: { text: "Stopped", tone: "off" },
  paused: { text: "Paused", tone: "off" },
  failed: { text: "Stopped by an error", tone: "bad" },
  watchdog: { text: "Stopped by the watchdog", tone: "bad" },
  unreachable: { text: "Can't be reached", tone: "bad" },
  refused: { text: "No access", tone: "bad" },
};

export const nameOf = (n: Pick<ComputeNode, "name" | "ownName">) => n.name || n.ownName;
export const count = (n: number) => n.toLocaleString("en-US");
/** Like in the other lists: what isn't known is a dash. */
export const NONE = "–";
export const replies = (n: number) => (n === 1 ? "1 reply" : `${n} replies`);
export const gigabytes = (bytes: number) => {
  const g = bytes / 2 ** 30;
  return g < 10 ? g.toFixed(1) : String(Math.round(g));
};
export const usedOf = (b: { used: number; total: number } | null | undefined) => (b ? `${gigabytes(b.used)} of ${gigabytes(b.total)} GB` : NONE);
export const running = (n: Pick<ComputeNode, "running" | "slots">) => (n.running === null ? NONE : n.slots ? `${n.running} of ${n.slots}` : String(n.running));
export const speed = (n: Pick<ComputeNode, "tokensPerS">) => (n.tokensPerS === null ? NONE : `${n.tokensPerS < 10 ? n.tokensPerS.toFixed(1) : Math.round(n.tokensPerS)} tokens/s`);

export type GroupId = "context" | "storage" | "speed" | "advanced";
export const GROUPS: Array<{ id: GroupId; title: string }> = [
  { id: "context", title: "Context and replies" },
  { id: "storage", title: "Memory and disk" },
  { id: "speed", title: "Speed" },
  { id: "advanced", title: "Advanced" },
];

interface Said {
  group: GroupId;
  title: string;
  text: string;
  unit?: string;
  /** What the choices of a list are called, where their own names say little. */
  choices?: Record<string, string>;
}

const SAID: Record<string, Said> = {
  ctx: { group: "context", title: "Context length", text: "How much of a conversation the model sees at once. Longer takes more memory.", unit: "tokens" },
  slots: { group: "context", title: "Replies at the same time", text: "How many are written side by side. Each needs memory for a context of its own." },
  slot_ctx: { group: "context", title: "Sizes of the slots", text: "Each slot is for one conversation, so there are as many replies at the same time as slots. A conversation gets the smallest free one it fits in, and moves when it outgrows it." },
  kv: { group: "context", title: "Precision of the context", text: "Smaller formats leave room for a longer context and are a little less exact.", choices: { bf16: "bf16 (full size)", q8_0: "q8_0 (half)", q4_0: "q4_0 (a quarter)" } },
  vram_reserve_gb: { group: "storage", title: "Graphics memory left free", text: "For the screen, and for moments that need more.", unit: "GB" },
  ckpt: { group: "storage", title: "Keep conversations on disk", text: "A chat that goes on later is loaded from there instead of being read again." },
  ckpt_pool_gb: { group: "storage", title: "Disk space for conversations", text: "When it's full, the oldest ones go.", unit: "GB" },
  ckpt_min_free_gb: { group: "storage", title: "Disk space left free", text: "With less than this, no more conversations are kept.", unit: "GB" },
  lookup: { group: "speed", title: "Repeat known text faster", text: "Text that came up before is written in one go when this many tokens match. 0 turns it off.", unit: "tokens" },
  cpu_threads: { group: "speed", title: "Processor threads", text: "For the parts of the model that don't fit on the graphics card. 0 lets the engine decide." },
  chunk: { group: "speed", title: "Reading step", text: "How much of a long text is read at a time. 0 lets the engine decide.", unit: "tokens" },
  pcie_cold_prefill: { group: "speed", title: "Read long texts on the graphics card", text: "Sends it the parts of the model it lacks while a text is read.", choices: { auto: "Automatic", on: "On", off: "Off" } },
  adapt: { group: "speed", title: "Adapt to use", text: "Moves the parts of the model that are used most to the graphics card." },
  pass_convs: { group: "speed", title: "Replies in one pass", text: "How many of the replies being written share each step. More is faster when several people write at once." },
  promote: { group: "advanced", title: "Uses until a part moves", text: "How often a part of the model is used before it goes to the graphics card. 0 turns it off." },
  expert_profile: { group: "advanced", title: "Load the most used parts first", text: "Starts with the parts of the model that were used most before.", choices: { auto: "Automatic", off: "Off" } },
  ckpt_chunk: { group: "advanced", title: "Distance between save points", text: "In long texts, a conversation on disk can be picked up at each of these.", unit: "tokens" },
  layer_bits: { group: "advanced", title: "Precision of the fixed layers", text: "For the layers every token goes through. Fewer bits take less memory.", unit: "bits" },
  mxfp4_only: { group: "advanced", title: "Run experts only as MXFP4", text: "Their own format, without converting. Only off for comparisons." },
  slot_plan: { group: "advanced", title: "Extra parts on the graphics card", text: "For each block of the model how many, like 4:45,5:60. Empty turns it off." },
};

export function said(name: string, o: EngineOption): Said {
  const known = Object.hasOwn(SAID, name) ? SAID[name]! : null;
  return known ?? { group: "advanced", title: name, text: o.description ?? "" };
}

/** A value in a sentence or a note. */
export function shown(v: SettingValue | undefined, s?: Said): string {
  if (v === undefined) return NONE;
  if (typeof v === "boolean") return v ? "on" : "off";
  if (v === "") return "empty";
  return typeof v === "number" ? `${count(v)}${s?.unit ? ` ${s.unit}` : ""}` : v;
}

/** The size of each slot in these settings, in tokens. */
export const slotSizes = (v: EngineValues): number[] => (typeof v.slot_ctx === "string" && v.slot_ctx ? v.slot_ctx.split(",").map(Number) : Array.from({ length: Number(v.slots) || 0 }, () => Number(v.ctx) || 0));

/** The settings with slots of these sizes. Equal ones are said the way every engine understands. */
export function withSizes(v: EngineValues, sizes: number[]): EngineValues {
  return { ...v, slots: sizes.length, ctx: Math.max(...sizes), slot_ctx: sizes.every((n) => n === sizes[0]) ? "" : sizes.join(",") };
}

/** "3 of 196,608 and 1 of 393,216 tokens" */
export function sizesShown(sizes: number[]): string {
  const by = new Map<number, number>();
  for (const n of sizes) by.set(n, (by.get(n) ?? 0) + 1);
  const parts = [...by].sort(([a], [b]) => a - b).map(([size, n]) => `${n} of ${count(size)}`);
  return `${parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`} tokens`;
}

/** What other settings change, in words: the sizes of the slots are one thing, though they are three settings. */
export function changesShown(from: EngineValues, to: EngineValues, schema: Record<string, EngineOption>): string {
  const sized = Object.hasOwn(schema, "slot_ctx");
  const slots = sized && String(slotSizes(from)) !== String(slotSizes(to)) ? [`Slots: ${sizesShown(slotSizes(to))}`] : [];
  const others = Object.keys(from).filter((k) => from[k] !== to[k] && !(sized && SLOTS.includes(k)));
  return [...slots, ...others.map((k) => `${said(k, schema[k] ?? { type: "string" }).title} ${shown(to[k], said(k, schema[k] ?? { type: "string" }))}`)].join(", ");
}
/** The settings that together say what slots there are. */
export const SLOTS = ["ctx", "slots", "slot_ctx"];

/** Less than this over the watchdog's limit is close to it. */
const CLOSE = 2 ** 30;
/**
 * What other sizes would do to the node's memory. The cache is on the graphics card, but the parts of the model it takes the
 * place of go to the computer's memory. Null: nothing to say, or not known.
 */
export function memoryFor(sizes: number[], now: number[], cost: { token: number; slot: number } | null, machine: { memoryFree: number | null; memoryLimit: number | null } | null): { text: string; close: boolean } | null {
  if (!cost) return null;
  const sum = (l: number[]) => l.reduce((a, b) => a + b, 0) * cost.token + l.length * cost.slot;
  const more = sum(sizes) - sum(now);
  if (Math.abs(more) < 0.05 * 2 ** 30) return null;
  if (more < 0) return { text: `Takes about ${gigabytes(-more)} GB less memory than now.`, close: false };
  const { memoryFree: free, memoryLimit: limit } = machine ?? { memoryFree: null, memoryLimit: null };
  const takes = `Takes about ${gigabytes(more)} GB more memory than now`;
  if (free === null) return { text: `${takes}.`, close: false };
  const left = free - more;
  if (limit !== null && left < limit) return { text: `${takes}. Only ${gigabytes(free)} GB is free, and the watchdog stops the engine when less than ${gigabytes(limit)} GB is left. This will probably not work.`, close: true };
  const stays = `${takes}, so about ${gigabytes(left)} GB stays free.`;
  return limit !== null && left < limit + CLOSE ? { text: `${stays} That's close: the watchdog stops the engine when less than ${gigabytes(limit)} GB is left.`, close: true } : { text: stays, close: false };
}

/** What is typed into a number's field; null: not a number. */
export function numberIn(text: string): number | null {
  const t = text.trim().replace(/[\s,](?=\d{3}(\D|$))/g, "").replace(",", ".");
  return /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : null;
}

/** What is wrong with a value, before it's sent. The node has the last word. */
export function wrongWith(v: SettingValue | null, o: EngineOption): string | null {
  if (o.type === "integer" || o.type === "number") {
    if (typeof v !== "number") return "Enter a number.";
    if (o.type === "integer" && !Number.isInteger(v)) return "Enter a whole number.";
    if ((o.minimum !== undefined && v < o.minimum) || (o.maximum !== undefined && v > o.maximum)) return `Use ${count(o.minimum ?? 0)} to ${count(o.maximum ?? 0)}.`;
  }
  if (o.type === "string" && typeof v === "string" && !o.enum) {
    if (o.maxLength && v.length > o.maxLength) return `Use at most ${o.maxLength} characters.`;
    if (o.pattern) {
      try {
        if (!new RegExp(o.pattern).test(v)) return "This doesn't have the right form.";
      } catch {
        // a pattern only the node understands
      }
    }
  }
  return null;
}
