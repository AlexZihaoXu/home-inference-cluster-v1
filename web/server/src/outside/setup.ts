// The settings with which a coding agent uses /v1: what each agent's own file needs, made from what the nodes offer now. The
// setup scripts (connect/) only put them in, so a changed model means running them again, not another script. The API key is
// never in here: each agent reads it from a file that only its user can read.

import { buildModel, type NodeModelInfo } from "../llm.ts";
import type { Prices } from "../models.ts";

/**
 * What this server is called in an agent's settings, where a model is PROVIDER/its-id: its host name, so that two servers can be
 * side by side. For the scripts too (connect/scripts.ts). Neither agent takes just anything: in a reference to a model the
 * first "/" ends the provider, opencode begins a variant at "#", and pi reads a thinking level behind ":", so there is no port,
 * and an IPv6 address has "-" for ":" and no brackets. A name without a dot could be that of a provider the agents know
 * themselves ("inference" is one of opencode's), whose models would mix with ours.
 */
export function providerId(address: string): string {
  const host = new URL(address).hostname.toLowerCase();
  if (host.startsWith("[")) return host.slice(1, -1).replaceAll(":", "-");
  return host.includes(".") ? host : `${host}-server`;
}
/** What it was called everywhere at first. The scripts of then still ask for settings with it, so it's what one gets without
 * `?provider=host`; those of now rename it (connect.sh, connect.ps1). */
export const OLD_PROVIDER = "inference-v1";
/** Where the scripts put opencode's key. In opencode's folder for data, beside its own keys: the one for settings is what
 * people keep in a git repository. One for each server, as they have different keys. */
const opencodeKey = (id: string) => `~/.local/share/opencode/${id}.key`;

/** `id`: the one for programs (models.ts). `others`: what else a file from before may call it. */
export interface SetupModel { info: NodeModelInfo; id: string; name: string; prices: Prices | null; others: readonly string[] }
export interface SetupOf {
  /** The provider's id (above), and its name for people. */
  id: string;
  product: string;
  /** The address of /v1, as the caller reached it. */
  base: string;
  /** The most tokens one answer may have. */
  maxOutput: number;
}

/** What a model can take, in tokens, and whether it reads pictures: what goes into the agents' files, and what the scripts and
 * the settings page say about it. `answer`: the longest one; agents keep room for it in the context, so not much where that's small. */
const limitsOf = (info: NodeModelInfo, maxOutput: number) =>
  ({ context: info.max_context, answer: Math.min(maxOutput, Math.floor(info.max_context / 4)), images: info.capabilities?.images === true });

export interface Offer { id: string; name: string; context: number; answer: number; images: boolean; others: readonly string[] }
export const offers = (list: readonly SetupModel[], maxOutput: number): Offer[] => list.map(({ info, id, name, others }) => ({ id, name, ...limitsOf(info, maxOutput), others }));

/** One model a line, its id and its name: for a script without anything that reads JSON. With `details` also its context, its
 * longest answer and "pictures" or "text", and with `ids` its other ids, a column each. Only when asked for: older scripts take all
 * that follows the last column they know for a part of it. */
export const modelLines = (list: readonly Offer[], details: boolean, ids = false): string =>
  list.map((m) => `${[oneLine(m.id), oneLine(m.name), ...(details ? [m.context, m.answer, m.images ? "pictures" : "text"] : []), ...(ids ? m.others.map(oneLine) : [])].join("\t")}\n`).join("");
const oneLine = (s: string) => s.replace(/[\p{Cc}\p{Cf}]+/gu, " ").trim();

/** The levels under the names agents have for them. What the node calls xhigh is "max" to this model (its template knows low,
 * high and max), in our own chat and in pi, which has both names; /v1 takes either. */
const levelName = (l: string) => (l === "xhigh" ? "max" : l);

/** For pi's models.json: its docs/models-configuration.md. */
export function forPi(list: readonly SetupModel[], of: SetupOf): object {
  return {
    providers: {
      [of.id]: {
        name: of.product, baseUrl: of.base, api: "openai-completions",
        models: list.map(({ info, id, name, prices }) => {
          // The same as our own server uses, which runs on pi's library too.
          const m = buildModel(info, "", of.maxOutput);
          const { reasoning, thinkingLevelMap, compat } = m;
          // What pi takes for newly read is what isn't cached. It would count tokens written to a cache on top, which /v1 never names.
          const cost = { input: prices?.input ?? 0, output: prices?.output ?? 0, cacheRead: prices?.cached ?? 0, cacheWrite: 0 };
          const { context, answer, images } = limitsOf(info, of.maxOutput);
          return { id, name, reasoning, ...(reasoning ? { thinkingLevelMap: { ...thinkingLevelMap, xhigh: null, max: thinkingLevelMap?.xhigh ? "max" : null } } : {}), input: images ? ["text", "image"] : ["text"], contextWindow: context, maxTokens: answer, cost, compat };
        }),
      },
    },
  };
}

/** For pi's settings.json. */
export const piDefault = (id: string, model: string): object => ({ defaultProvider: id, defaultModel: model });

/**
 * For opencode.json. In the form of opencode 1, which version 2 reads as well (tried with 1.19.6 and 2.6.7): with the form of
 * version 2, `providers`, version 1 doesn't start at all, and people have either.
 */
export function forOpencode(list: readonly SetupModel[], of: SetupOf, chosen: string | null): object {
  return {
    $schema: "https://opencode.ai/config.json",
    ...(chosen === null ? {} : { model: `${of.id}/${chosen}` }),
    provider: {
      [of.id]: {
        npm: "@ai-sdk/openai-compatible", name: of.product, options: { baseURL: of.base, apiKey: `{file:${opencodeKey(of.id)}}` },
        models: Object.fromEntries(list.map(({ info, id, name, prices }) => {
          const m = buildModel(info, "", of.maxOutput);
          const { context, answer, images } = limitsOf(info, of.maxOutput);
          return [id, {
            name, tool_call: info.capabilities?.tools === true, attachment: images, modalities: { input: images ? ["text", "image"] : ["text"], output: ["text"] },
            limit: { context, output: answer }, cost: { input: prices?.input ?? 0, output: prices?.output ?? 0, ...(prices ? { cache_read: prices.cached } : {}) }, reasoning: m.reasoning,
            ...(m.reasoning ? { interleaved: { field: "reasoning_content" }, variants: Object.fromEntries((info.thinking?.levels ?? []).map(levelName).map((l) => [l, { reasoningEffort: l }])) } : {}),
          }];
        })),
      },
    },
  };
}
