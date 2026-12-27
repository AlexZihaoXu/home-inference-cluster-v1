// The model looks up where places are, for the maps in its answers (docs/maps.md, INF-38): from data on this server only (find.ts).
// What it looks up says what the person is interested in: it's in this chat's steps, and in no log and no error.

import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import type { PlacesView } from "../steps.ts";
import type { Answer, Found, PlaceFinder } from "./find.ts";

export const PLACE_TOOL = "find_place";
export const PLACE_LIMITS = { places: 12, text: 150 };

const line = (v: unknown) => (typeof v === "string" ? v.replace(/[\p{C}\s]+/gu, " ").trim().slice(0, PLACE_LIMITS.text) : "");
const km = (n: number) => (n < 0.95 ? `${Math.max(50, Math.round((n * 1000) / 50) * 50)} m` : `${n < 10 ? n.toFixed(1) : Math.round(n).toLocaleString("en-US")} km`);
const at = (f: Found) => `[${f.lat.toFixed(5)}, ${f.lon.toFixed(5)}] ${f.name} (${f.kind}${f.where ? `, ${f.where}` : ""})${f.km === undefined ? "" : `, ${km(f.km)} away`}`;

/** For the model: one place. */
function said(asked: string, a: Answer): string {
  const [first, ...others] = a.found;
  const lines = [`"${asked}":`];
  if (!first) lines[0] += " not found.";
  else if (a.kind) lines.push(...a.found.map((f) => `- ${at(f)}`));
  else {
    lines.push(`${a.sure === "weak" ? "Nothing is called exactly that. The closest, which may be something else: " : a.sure === "elsewhere" ? "Not there. Of that name, but somewhere else, so probably not what is meant: " : ""}${at(first)}`);
    if (others.length) lines.push(a.sure === "one" ? "Also called so:" : "Or, if that isn't the one that's meant:", ...others.map((f) => `- ${at(f)}`));
  }
  return [...lines, ...a.notes].join("\n");
}

/** For the model: those that can't be in the data, in one go. */
const outside = (asked: string[], area: string) =>
  `Not found: ${asked.map((a) => `"${a}"`).join(", ")}. Outside ${area} the data has only towns, large parks, lakes and rivers: no streets, buildings or sights. Don't ask here again for anything like that. For a map, use coordinates that a page gives or that you're certain of, and say that they're roughly right. Otherwise show the towns or districts, or list the places without a map.`;
const NOT_FOUND = "For those not found: don't guess. Try the town with it, or another name. If you have a web search, look up the address and find its street here. Otherwise use coordinates only if you're certain of them (a world-famous sight), say that they're roughly right, or leave the place out.";
const STRAIGHT = "Distances are in a straight line. The way by road is longer, and isn't known here: look it up if they want it, or leave it out. Don't estimate it.";

export function makePlaceTool(finder: PlaceFinder): AgentTool {
  const area = finder.streets;
  return {
    name: PLACE_TOOL, label: "Find places", executionMode: "sequential",
    description: `Get the true coordinates of places, for a map or a distance. ${area ? `Knows towns, large parks and waters everywhere, and streets, stations, parks and many buildings only in ${area}: don't ask for addresses, buildings or sights anywhere else.` : "Knows towns of about 5,000 people or more, no streets or buildings."} All places of a map in one call.`,
    parameters: { type: "object", required: ["places"], properties: {
      places: { type: "array", items: { type: "string" }, description: `Up to ${PLACE_LIMITS.places} names, each with its town, such as "Central Station, Amsterdam"${area ? ". Or a kind of place, for the nearest ones: \"library, Amsterdam\"" : ""}` },
      near: { type: "string", description: "Optional: what they are near, a name with its town or \"latitude, longitude\". You get the distances to it" },
    } },
    async execute(_id, params): Promise<AgentToolResult<{ view?: PlacesView }>> {
      const p = params as { places?: unknown; near?: unknown };
      const asked = [...new Set((Array.isArray(p.places) ? p.places : [p.places]).map(line).filter(Boolean))];
      const wrong = (text: string) => ({ content: [{ type: "text", text }], details: {}, isError: true }) as AgentToolResult<{ view?: PlacesView }>;
      if (!asked.length) return wrong("places is required: a list of names.");
      if (asked.length > PLACE_LIMITS.places) return wrong(`At most ${PLACE_LIMITS.places} places in one call.`);
      const near = line(p.near);
      const out: string[] = [], away: string[] = [], view: PlacesView = { kind: "places", places: [] };
      try {
        for (const text of asked) {
          const a = finder.find(text, near);
          if (a.outside) away.push(text);
          else out.push(said(text, a));
          const show = (f: Found) => ({ name: f.name, about: [f.kind, f.where].filter(Boolean).join(", "), ...(f.km === undefined ? {} : { km: Number(f.km.toFixed(1)) }) });
          view.places.push({ asked: text, found: (a.kind ? a.found : a.found.slice(0, 1)).map(show), ...(a.sure === "weak" || a.sure === "elsewhere" ? { weak: true as const } : {}) });
          await new Promise((go) => setImmediate(go)); // others get their turn
        }
      } catch {
        return wrong("The list of places can't be read right now. Go on without it.");
      }
      if (away.length) out.push(outside(away, finder.streets));
      if (away.length) view.known = finder.streets;
      if (view.places.some((x) => !x.found.length && !away.includes(x.asked))) out.push(NOT_FOUND);
      if (near && view.places.some((x) => x.found.some((f) => f.km !== undefined))) out.push(STRAIGHT);
      return { content: [{ type: "text", text: out.join("\n\n") }], details: { view } };
    },
  };
}
