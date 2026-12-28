// How long a conversation may be. models.json has what was right when pi was set up, and the server's owner can change it, also while pi
// works: with too much in mind pi would summarize too late, and the request would fail. So HIC is asked now and then.

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
interface Model { id: string; provider: string; contextWindow: number }
const EVERY = 3 * 60_000, LOOK = 10_000;

export class Limits {
  /** By model: what HIC said, and when it was asked. */
  private readonly known = new Map<string, { size?: number; at: number }>();
  constructor(private readonly o: { address: string; provider: string; key: () => Promise<string | undefined>; changed: () => void; every?: number; fetch?: Fetch }) {}

  /** Puts what is known into pi's own model, which it reads each time, and asks if that is long ago. Resolves when that is done; never fails. */
  async fit(model: Model | undefined): Promise<void> {
    if (!model || model.provider !== this.o.provider) return;
    const { id } = model, was = this.known.get(id);
    this.put(model, was?.size);
    if (was && Date.now() - was.at < (this.o.every ?? EVERY)) return;
    this.known.set(id, { ...was, at: Date.now() });
    try {
      const key = await this.o.key();
      if (!key) return;
      const r = await (this.o.fetch ?? fetch)(`${this.o.address}/v1/models/${encodeURIComponent(id)}`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(LOOK), redirect: "error" });
      const { context_length: size } = (await r.json()) as { context_length?: unknown };
      if (!r.ok || typeof size !== "number" || !Number.isSafeInteger(size) || size < 1024) return;
      this.known.set(id, { size, at: Date.now() });
      this.put(model, size);
    } catch { /* what is known stays */ }
  }
  private put(model: Model, size: number | undefined): void {
    if (size === undefined || model.contextWindow === size) return;
    try { model.contextWindow = size; this.o.changed(); } catch { /* a model that can't be changed */ }
  }
}
