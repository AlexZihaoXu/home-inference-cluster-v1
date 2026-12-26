// The index of the skill hic-knowledge, made from its pages: `bun test/knowledge.ts` writes it, a test sees that it's current.

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const FOLDER = join(import.meta.dir, "../hic-core/skills/hic-knowledge");
export const areas = () => readdirSync(FOLDER, { withFileTypes: true }).filter((d) => d.isDirectory() && readdirSync(join(FOLDER, d.name)).length > 0).map((d) => d.name).sort();
export const pages = () => areas().flatMap((a) => readdirSync(join(FOLDER, a)).sort().map((f) => {
  const text = readFileSync(join(FOLDER, a, f), "utf8"), [title, about] = text.split("\n").filter((l) => l.trim());
  return { path: `${a}/${f}`, title: title!, about: about!, text };
}));

export const skill = () => `---
name: hic-knowledge
description: Everything about HIC, the user's own AI server - its models, speed and limits, web chat, Code page, tools in pi, API, keys, privacy, settings, and what to do when something doesn't work. Read it before you answer a question about HIC, or when you don't know which of its tools to use or what they can do. Read it instead of searching the source code of HIC's package.
---

# HIC

HIC (Home Inference Cluster) is a small AI platform that somebody runs at home, for themselves and the people they invite. Open models run on its own graphics cards. It has a web chat, a page to follow pi sessions (Code), and an API like OpenAI's. In pi there are its models and the package \`hic-core\`.

## Find it

One page mostly answers a whole question. Choose it here and read it; the paths begin at the folder of this file:

${pages().map((p) => `- \`${p.path}\`: ${p.about}`).join("\n")}

Not sure which one? Search all of them, with one or two plain words:

\`\`\`sh
grep -rin "time slicing" "<folder of this file>" --include="*.md"
\`\`\`

## When you answer

- Say only what was asked for, in your own words. What isn't there you don't know: say so, and don't guess from other products.
- Numbers that somebody can change are given as they are at first. The models here, with their context and prices: \`~/.pi/agent/models.json\`. How busy the server is: the line below pi's editor, which only the user sees.
- Never read, show or ask for an API key. pi keeps it in \`auth.json\`: don't open that file.
- How to use a tool well is in the skills \`subagents\`, \`background-commands\`, \`artifacts\` and \`hic\`.
- The code and longer documentation: https://github.com/AlexZihaoXu/home-inference-cluster-v1
`;

if (import.meta.main) { writeFileSync(join(FOLDER, "SKILL.md"), skill()); console.log(`${pages().length} pages`); }
