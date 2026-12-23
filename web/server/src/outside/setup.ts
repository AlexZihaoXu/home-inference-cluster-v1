// The settings with which a coding agent uses /v1: what each agent's own file needs, made from what the nodes offer now. The
// setup scripts (connect/) only put them in, so a changed model means running them again, not another script. The API key is
// never in here: each agent reads it from a file that only its user can read.

import { buildModel, type NodeModelInfo } from "../llm.ts";

/** What we're called in an agent's settings; models are PROVIDER/id there. ("inference" is taken: opencode's catalog has a
 * provider with that id, and would add its models to ours.) connect.sh and connect.ps1 have it too. */
export const PROVIDER = "inference-v1";
/** Where the scripts put opencode's key. In opencode's folder for data, beside its own keys: the one for settings is what
 * people keep in a git repository. */
const OPENCODE_KEY = `~/.local/share/opencode/${PROVIDER}.key`;

export interface SetupModel { info: NodeModelInfo; name: string }
export interface SetupOf {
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

export interface Offer { id: string; name: string; context: number; answer: number; images: boolean }
export const offers = (list: readonly SetupModel[], maxOutput: number): Offer[] => list.map(({ info, name }) => ({ id: info.id, name, ...limitsOf(info, maxOutput) }));

/** One model a line, its id and its name: for a script without anything that reads JSON. With `details` also its context, its
 * longest answer and "pictures" or "text". Only when asked for: older scripts take all that follows the id for the name. */
export const modelLines = (list: readonly Offer[], details: boolean): string =>
  list.map((m) => `${[oneLine(m.id), oneLine(m.name), ...(details ? [m.context, m.answer, m.images ? "pictures" : "text"] : [])].join("\t")}\n`).join("");
const oneLine = (s: string) => s.replace(/[\p{Cc}\p{Cf}]+/gu, " ").trim();

/** The levels under the names agents have for them. What the node calls xhigh is "max" to this model (its template knows low,
 * high and max), in our own chat and in pi, which has both names; /v1 takes either. */
const levelName = (l: string) => (l === "xhigh" ? "max" : l);

/** For pi's models.json: its docs/models-configuration.md. */
export function forPi(list: readonly SetupModel[], of: SetupOf): object {
  return {
    providers: {
      [PROVIDER]: {
        name: of.product, baseUrl: of.base, api: "openai-completions",
        models: list.map(({ info, name }) => {
          // The same as our own server uses, which runs on pi's library too.
          const m = buildModel(info, "", of.maxOutput);
          const { id, reasoning, cost, thinkingLevelMap, compat } = m;
          const { context, answer, images } = limitsOf(info, of.maxOutput);
          return { id, name, reasoning, ...(reasoning ? { thinkingLevelMap: { ...thinkingLevelMap, xhigh: null, max: thinkingLevelMap?.xhigh ? "max" : null } } : {}), input: images ? ["text", "image"] : ["text"], contextWindow: context, maxTokens: answer, cost, compat };
        }),
      },
    },
  };
}

/** For pi's settings.json. */
export const piDefault = (model: string): object => ({ defaultProvider: PROVIDER, defaultModel: model });

/**
 * For opencode.json. In the form of opencode 1, which version 2 reads as well (tried with 1.19.6 and 2.6.7): with the form of
 * version 2, `providers`, version 1 doesn't start at all, and people have either.
 */
export function forOpencode(list: readonly SetupModel[], of: SetupOf, chosen: string | null): object {
  return {
    $schema: "https://opencode.ai/config.json",
    ...(chosen === null ? {} : { model: `${PROVIDER}/${chosen}` }),
    provider: {
      [PROVIDER]: {
        npm: "@ai-sdk/openai-compatible", name: of.product, options: { baseURL: of.base, apiKey: `{file:${OPENCODE_KEY}}` },
        models: Object.fromEntries(list.map(({ info, name }) => {
          const m = buildModel(info, "", of.maxOutput);
          const { context, answer, images } = limitsOf(info, of.maxOutput);
          return [info.id, {
            name, tool_call: info.capabilities?.tools === true, attachment: images, modalities: { input: images ? ["text", "image"] : ["text"], output: ["text"] },
            limit: { context, output: answer }, cost: { input: 0, output: 0 }, reasoning: m.reasoning,
            ...(m.reasoning ? { interleaved: { field: "reasoning_content" }, variants: Object.fromEntries((info.thinking?.levels ?? []).map(levelName).map((l) => [l, { reasoningEffort: l }])) } : {}),
          }];
        })),
      },
    },
  };
}
