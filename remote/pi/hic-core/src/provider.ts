// HIC's provider in pi with threads.ts below it. It's registered as a provider without models of its own: everything about it comes
// from models.json as before, and pi's own implementation does the work, only with another `fetch`.

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { Setup } from "./remove.ts";
import { newMemory, Threads, type Fetch, type Memory } from "./threads.ts";

const MEMORY = Symbol.for("hic.threads.memory");
const box = globalThis as unknown as Record<symbol, Record<string, Memory> | undefined>;

type Run = (model: never, context: never, options?: { fetch?: Fetch }) => unknown;

/** Undefined if this pi doesn't have what it takes: then requests go their usual way. */
export async function provide(pi: ExtensionAPI, setup: Setup, on: () => boolean): Promise<Threads | undefined> {
  try {
    const { createProvider, openAICompletionsApi } = await import("@earendil-works/pi-ai/compat");
    const memory = ((box[MEMORY] ??= {})[setup.address] ??= newMemory()), threads = new Threads(setup.address, memory, on), pis = openAICompletionsApi();
    const ours = (run: Run): Run => (model, context, options) => run(model, context, { ...options, fetch: threads.over(options?.fetch ?? ((url, init) => globalThis.fetch(url, init))) });
    pi.registerProvider(createProvider({
      id: setup.provider,
      // As pi does for a provider that is only in models.json: the key is the one in auth.json.
      auth: { apiKey: { name: "API key", resolve: async ({ credential }) => (credential?.key ? { auth: { apiKey: credential.key }, ...(credential.env ? { env: credential.env } : {}), source: "stored credential" } : undefined) } },
      models: [],
      api: { "openai-completions": { stream: ours(pis.stream as unknown as Run) as typeof pis.stream, streamSimple: ours(pis.streamSimple as unknown as Run) as typeof pis.streamSimple } },
    }));
    return threads;
  } catch { return undefined; }
}
