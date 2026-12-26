// The pages about HIC itself, as the package for pi has them (remote/pi/hic-core/skills/hic-knowledge): one tree for both. Read when the
// server is bundled: this is imported as a macro.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface Page {
  /** "basics/speed" */
  path: string;
  title: string;
  /** What it answers, in a sentence: the first one under its title. */
  about: string;
  text: string;
}

export function knowledgePages(): Page[] {
  // The same place in the repository and in the image (web/Dockerfile).
  const from = join(import.meta.dir, "../../../../remote/pi/hic-core/skills/hic-knowledge");
  const areas = readdirSync(from, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  const all = areas.flatMap((area) => readdirSync(join(from, area)).filter((f) => f.endsWith(".md")).sort().map((f) => {
    const text = readFileSync(join(from, area, f), "utf8").trim(), [title = "", about = ""] = text.split("\n").filter((l) => l.trim());
    if (!title.startsWith("# ") || !about || about.startsWith("#")) throw new Error(`${area}/${f}: its title comes first, then a line that says what it answers`);
    return { path: `${area}/${f.slice(0, -3)}`, title: title.slice(2).trim(), about: about.trim(), text };
  }));
  if (all.length < 5) throw new Error("the pages about HIC aren't there");
  return all;
}
