// The package for pi (remote/pi, docs/remote-sessions.md) as one text that the setup scripts take apart. Runs when the server is
// bundled, so what is handed out is fixed then: this is imported as a macro, and nothing of it is in the running server.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Before each file's name. The scripts look for it at the beginning of a line. */
const MARK = "=====> ";

export function piPackage(): { version: string; text: string } {
  // The same place in the repository and in the image (web/Dockerfile).
  const from = join(import.meta.dir, "../../../../remote/pi");
  const files = (readdirSync(from, { recursive: true, withFileTypes: true }))
    .filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name).slice(from.length + 1).replaceAll("\\", "/"))
    .filter((f) => /^(?:package\.json|README\.md|remove\.mjs|src\/.+|skills\/.+)$/.test(f)).sort();
  const version = (JSON.parse(readFileSync(join(from, "package.json"), "utf8")) as { version: string }).version;
  if (!/^\d+\.\d+\.\d+$/.test(version) || files.length < 5) throw new Error("remote/pi isn't the package");
  const parts = files.map((f) => {
    const text = readFileSync(join(from, f), "utf8");
    // What the scripts can't carry over byte by byte with the little that every computer has.
    if (!/^[A-Za-z0-9_./-]+$/.test(f) || f.includes("..") || !text.endsWith("\n") || text.includes("\r") || text.includes("\0") || `\n${text}`.includes(`\n${MARK}`)) throw new Error(`remote/pi/${f} can't be handed out like this`);
    return `${MARK}${f}\n${text}`;
  });
  const about = `hic ${version}, a package for pi. The setup script puts these files into the folder hic beside pi's settings, if you say yes to it.\nThis is all of it. A line that begins with ${MARK.trim()} has the name of the file that follows.\n\n`;
  return { version, text: about + parts.join("") };
}
