// The packages for pi (remote/pi, docs/remote-sessions.md), hic-core and its extras, as one text that the setup scripts take apart. Runs
// when the server is bundled, so what is handed out is fixed then: this is imported as a macro, and nothing of it is in the running
// server.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Before each file's name. The scripts look for it at the beginning of a line. */
const MARK = "=====> ";
/** What a version before had in its folder and none of the packages has any more. What moved from one to another isn't here. */
const GONE = ["src/limit.ts", "src/permission.ts", "skills/helpers/SKILL.md", "skills/hic-knowledge/pi/helpers-and-workflows.md"];

export interface PiPackage {
  version: string; text: string;
  /** The files of all packages, now and before, as they're called in their folder, and the folders these are in, from the inside
   * out. An update and removing take these out by name, wherever they are, and nothing else. */
  files: string[]; folders: string[];
}
export function piPackage(): PiPackage {
  // The same place in the repository and in the image (web/Dockerfile).
  const from = join(import.meta.dir, "../../../../remote/pi");
  const all = (readdirSync(from, { recursive: true, withFileTypes: true }))
    .filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name).slice(from.length + 1).replaceAll("\\", "/"))
    .filter((f) => /^hic(?:-[a-z]+)+\/(?:package\.json|README\.md|remove\.mjs|src\/.+|skills\/.+)$/.test(f)).sort();
  const versions = all.filter((f) => /^[^/]+\/package\.json$/.test(f)).map((f) => (JSON.parse(readFileSync(join(from, f), "utf8")) as { version: string }).version), version = versions[0] ?? "";
  if (!/^\d+\.\d+\.\d+$/.test(version) || versions.some((v) => v !== version) || !all.includes("hic-core/package.json")) throw new Error("remote/pi doesn't have the packages, all with one version");
  const parts = all.map((f) => {
    const text = readFileSync(join(from, f), "utf8");
    // What the scripts can't carry over byte by byte with the little that every computer has.
    if (!/^[A-Za-z0-9_./-]+$/.test(f) || f.includes("..") || !text.endsWith("\n") || text.includes("\r") || text.includes("\0") || `\n${text}`.includes(`\n${MARK}`)) throw new Error(`remote/pi/${f} can't be handed out like this`);
    return `${MARK}${f}\n${text}`;
  });
  const files = [...new Set([...all.map((f) => f.slice(f.indexOf("/") + 1)), ...GONE])].sort();
  const above = (f: string): string[] => (f.includes("/") ? [f.slice(0, f.lastIndexOf("/")), ...above(f.slice(0, f.lastIndexOf("/")))] : []);
  const deep = (f: string) => f.split("/").length, folders = [...new Set(files.flatMap(above))].sort((a, b) => deep(b) - deep(a) || (a < b ? -1 : 1));
  const about = `hic ${version}, packages for pi: hic-core, and its extras. The setup script puts the folders of those that you choose beside pi's settings.\nThis is all of it. A line that begins with ${MARK.trim()} has the name of the file that follows.\n\n`;
  return { version, text: about + parts.join(""), files, folders };
}
