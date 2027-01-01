// How the server is at this moment, in a few lines for the model (knowledge.ts): what the person asking could see too. Nobody's
// name, address or chat is in it.

import { effortInfo } from "../llm.ts";
import { DEFAULT, type Models } from "../models.ts";
import type { NodePool } from "../nodes/pool.ts";
import type { Settings } from "../settings.ts";

const n = (v: number) => v.toLocaleString("en-US");
/** "2 of 65,536 tokens, 2 of 458,752" */
const sizes = (list: readonly number[]) => [...new Set(list)].sort((a, b) => a - b).map((s, i) => `${list.filter((x) => x === s).length} of ${n(s)}${i ? "" : " tokens"}`).join(", ");

export function rightNow({ pool, models, settings, person }: { pool: NodePool; models: Models; settings: Settings; person: string }): string {
  const used = pool.current(), lines: string[] = [];
  for (const m of pool.models()) {
    const efforts = effortInfo(m).levels.map((l) => l.label), price = models.prices(m.id);
    lines.push([
      `- Model ${models.nameOf(m.id)} (id for programs: ${models.publicId(m.id)})${m.id === used?.id ? ", which writes this chat" : ""}: context ${n(m.max_context)} tokens`,
      m.capabilities?.images ? "sees pictures" : "doesn't see pictures",
      `effort ${efforts.join(", ") || "can't be chosen"}`,
      ...(price ? [`estimated price for a million tokens: $${price.input} input, $${price.cached} cached, $${price.output} output`] : []),
      ...(pool.canUse(m.id) ? [] : ["it can't be used at this moment"]),
    ].join("; ") + ".");
  }
  if (!lines.length) lines.push("- No model is known.");
  else if (!models.has(DEFAULT)) lines.push(`- For programs and pi, the id ${DEFAULT} always means the model that writes the chats.`);
  const node = pool.nodeOf(person);
  if (node) {
    const { running, waiting } = node.busy, speed = node.tokensPerS;
    const slots = node.slots ? `${node.slots} slots${node.slotList ? ` (${sizes(node.slotList.map((s) => s.size))})` : ""}, ` : "";
    lines.push(`- ${slots}${n(running + waiting)} requests with this one${speed ? `; an answer is written with about ${Math.max(1, Math.round(speed))} tokens a second` : ""}.`);
  }
  lines.push(`- A slice is ${n(settings.get("sliceTokens"))} tokens; ${settings.get("activePeople")} people are answered at the same time; links for anyone are ${settings.get("publicLinks") ? "on" : "off"}.`);
  return lines.join("\n");
}
