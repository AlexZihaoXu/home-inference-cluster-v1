// How long a conversation may be. models.json has what was right when pi was set up, and the server's owner can change it, also while pi
// works: with too much in mind pi would summarize too late, and the request would fail. So HIC is asked now and then.
// The model "default" can even become another model: then also whether it sees pictures, and how it can think.

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
type Levels = Partial<Record<string, string | null>>;
interface Model { id: string; provider: string; contextWindow: number; maxTokens?: number; input?: unknown; reasoning?: boolean; thinkingLevelMap?: unknown }
/** What HIC says of a model. */
interface Said { size: number; images?: boolean; levels?: string[] }
const DEFAULT = "default";
const EVERY = 3 * 60_000, LOOK = 10_000;

export class Limits {
  /** By model: what HIC said, and when it was asked. */
  private readonly known = new Map<string, { said?: Said; at: number }>();
  constructor(private readonly o: { address: string; provider: string; key: () => Promise<string | undefined>; changed: () => void; every?: number; fetch?: Fetch }) {}

  /** Puts what is known into pi's own model, which it reads each time, and asks if that is long ago. Resolves when that is done; never fails. */
  async fit(model: Model | undefined): Promise<void> {
    if (!model || model.provider !== this.o.provider) return;
    const { id } = model, was = this.known.get(id);
    this.put(model, was?.said);
    if (was && Date.now() - was.at < (this.o.every ?? EVERY)) return;
    this.known.set(id, { ...was, at: Date.now() });
    try {
      const key = await this.o.key();
      if (!key) return;
      const r = await (this.o.fetch ?? fetch)(`${this.o.address}/v1/models/${encodeURIComponent(id)}`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(LOOK), redirect: "error" });
      const { context_length: size, images, reasoning_efforts: levels } = (await r.json()) as { context_length?: unknown; images?: unknown; reasoning_efforts?: unknown };
      if (!r.ok || typeof size !== "number" || !Number.isSafeInteger(size) || size < 1024) return;
      const said: Said = { size, ...(typeof images === "boolean" ? { images } : {}), ...(Array.isArray(levels) ? { levels: levels.filter((l) => typeof l === "string") } : {}) };
      this.known.set(id, { said, at: Date.now() });
      this.put(model, said);
    } catch { /* what is known stays */ }
  }
  private put(model: Model, said: Said | undefined): void {
    if (!said) return;
    const next: Partial<Model> = { contextWindow: said.size };
    if (model.id === DEFAULT) {
      if (model.maxTokens) next.maxTokens = Math.min(model.maxTokens, Math.floor(said.size / 4));
      if (said.images !== undefined) next.input = said.images ? ["text", "image"] : ["text"];
      if (said.levels) { next.reasoning = said.levels.length > 0; if (next.reasoning) next.thinkingLevelMap = mapOf(said.levels); }
    }
    if ((Object.keys(next) as (keyof Model)[]).every((k) => JSON.stringify(model[k]) === JSON.stringify(next[k]))) return;
    try { Object.assign(model, next); this.o.changed(); } catch { /* a model that can't be changed */ }
  }
}

/** As the setup writes it into models.json (web/server/src/outside/setup.ts). */
function mapOf(levels: readonly string[]): Levels {
  const has = (l: string) => (levels.includes(l) ? l : null);
  return { off: has("none"), minimal: has("minimal"), low: has("low"), medium: has("medium"), high: has("high"), xhigh: null, max: levels.includes("xhigh") ? "max" : null };
}
