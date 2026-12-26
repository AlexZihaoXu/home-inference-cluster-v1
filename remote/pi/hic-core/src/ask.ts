// A request to HIC with the user's key, for the tools of the parts.

import { oneLine } from "./protocol.ts";
import type { Setup } from "./remove.ts";

type Json = Record<string, any>;
const ASK_MS = 30_000;

export interface Access { setup: Setup; key: string }

/** One request to HIC with the user's key. What went wrong is thrown, in words for the model; `old`: the server doesn't know this address yet. */
export async function askHic({ setup, key }: Access, method: string, path: string, body: Json | undefined, o: { fetch?: typeof fetch | undefined; signal?: AbortSignal | undefined; stopped: string; old: string }): Promise<{ status: number; body: Json }> {
  const late = AbortSignal.timeout(ASK_MS);
  let r: Response, said: Json;
  try {
    r = await (o.fetch ?? fetch)(`${setup.address}${path}`, {
      method, headers: { authorization: `Bearer ${key}`, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), redirect: "error", signal: o.signal ? AbortSignal.any([o.signal, late]) : late,
    });
    const v: unknown = await r.json();
    said = v !== null && typeof v === "object" ? (v as Json) : {};
  } catch {
    if (o.signal?.aborted) throw new Error(o.stopped);
    throw new Error(`HIC (${setup.address}) couldn't be reached. Try again later.`);
  }
  if (r.status === 404 && said.error?.code === "unknown_url") throw new Error(o.old);
  if (!r.ok && r.status !== 409) throw new Error(oneLine(said.error?.message, 500) || `HIC answered with ${r.status}.`);
  return { status: r.status, body: said };
}
