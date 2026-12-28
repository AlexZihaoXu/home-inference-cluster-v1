// HIC's provider in pi with threads.ts below it. It's registered as a provider without models of its own: everything about it comes
// from models.json as before, and pi's own implementation does the work, only with another `fetch`, and outage.ts around it for
// when HIC is away.

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { patient, type Out, type Outage, type Run } from "./outage.ts";
import type { Setup } from "./remove.ts";
import { newMemory, Threads, type Memory } from "./threads.ts";

const MEMORY = Symbol.for("hic.threads.memory");
const box = globalThis as unknown as Record<symbol, Record<string, Memory> | undefined>;

/** Undefined if this pi doesn't have what it takes: then requests go their usual way. */
export async function provide(pi: ExtensionAPI, setup: Setup, on: () => boolean, outage: Outage): Promise<Threads | undefined> {
  try {
    const { createAssistantMessageEventStream, createProvider, openAICompletionsApi } = await import("@earendil-works/pi-ai/compat");
    const memory = ((box[MEMORY] ??= {})[setup.address] ??= newMemory()), threads = new Threads(setup.address, memory, on), pis = openAICompletionsApi();
    const ours = (run: Run): Run => patient(run, { outage, out: () => createAssistantMessageEventStream() as unknown as Out, over: (fetch) => threads.over(fetch), back: () => threads.sure() });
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
