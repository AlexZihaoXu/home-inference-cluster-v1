// The words and examples on the pages about API keys.

import type { ApiKey, OfferedModel } from "@/lib/api";
import { dayInText, timeLabel } from "@/lib/time";

const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString();

/** How a key can be told from others without showing it. */
export const ending = (k: Pick<ApiKey, "tail">) => `Ends in ${k.tail}`;

export function lastUsed(k: Pick<ApiKey, "lastUsedAt">, now = Date.now()): string {
  if (k.lastUsedAt === null) return "not used yet";
  return sameDay(k.lastUsedAt, now) ? `last used at ${timeLabel(k.lastUsedAt).replace(/\s/g, "\u00a0")}` : `last used ${dayInText(k.lastUsedAt, new Date(now))}`;
}

/** The line under a key's name. */
export const aboutKey = (k: Pick<ApiKey, "tail" | "createdAt" | "lastUsedAt">, now = Date.now()) =>
  `${ending(k)}, made ${dayInText(k.createdAt, new Date(now))}, ${lastUsed(k, now)}`;

export type Example = "curl" | "python";
/** `address`: with /v1. The key stays out of it: it can't be shown again, and examples get passed around. */
export function example(kind: Example, address: string, model: string): string {
  if (kind === "python") {
    return `from openai import OpenAI

client = OpenAI(
    base_url=${JSON.stringify(address)},
    api_key="YOUR_KEY",
)
answer = client.chat.completions.create(
    model=${JSON.stringify(model)},
    messages=[{"role": "user", "content": "Hello!"}],
)
print(answer.choices[0].message.content)`;
  }
  return `curl ${address}/chat/completions \\
  -H "Authorization: Bearer YOUR_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": ${JSON.stringify(model)},
    "messages": [{"role": "user", "content": "Hello!"}]
  }'`;
}

export type System = "unix" | "windows";
/** The scripts that set up a coding agent, as the server has them (server/src/connect/). */
export const SCRIPTS: Record<System, string> = { unix: "/connect.sh", windows: "/connect.ps1" };
/** pi's own installers, as https://pi.dev and its README have them. */
export const INSTALL_PI: Record<System, string> = { unix: "curl -fsSL https://pi.dev/install.sh | sh", windows: 'powershell -c "irm https://pi.dev/install.ps1 | iex"' };
/** `origin`: the app's address, without a path. */
export const setupCommand = (on: System, origin: string): string =>
  on === "unix" ? `curl -fsSL ${origin}${SCRIPTS.unix} | bash` : `irm ${origin}${SCRIPTS.windows} | iex`;

/** What the script adds now: one or two models by name with their context, more by number. Null when none is known yet. */
export function addsNow(models: ReadonlyArray<Pick<OfferedModel, "name" | "context">>): string | null {
  if (models.length === 0) return null;
  const tokens = (n: number) => n.toLocaleString("en-US");
  if (models.length < 3) return `It adds ${models.map((m) => `${m.name} with ${tokens(m.context)} tokens of context`).join(" and ")}.`;
  const [least, most] = [Math.min, Math.max].map((of) => tokens(of(...models.map((m) => m.context))));
  return `It adds ${models.length} models with ${least === most ? most : `${least} to ${most}`} tokens of context.`;
}
