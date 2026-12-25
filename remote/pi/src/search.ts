// grep, find and ls for a helper whose file names them. pi has such tools, but they're off unless the user turns them on, and a tool that
// the main session doesn't have must not be a way around what it may do. So each is a command in the main session's bash, and whoever
// judges commands there sees this one as it is.

type Json = Record<string, any>;
export interface Search { name: string; label: string; description: string; parameters: object; command: (a: Json) => string }

/** One word for the shell, whatever is in it. */
export const quoted = (s: string): string => `'${s.replaceAll("'", `'\\''`)}'`;
const placeOf = (v: unknown): string => {
  const p = typeof v === "string" && v.trim() ? v.trim() : ".";
  return p === "~" ? '"$HOME"' : p.startsWith("~/") ? `"$HOME"/${quoted(p.slice(2))}` : quoted(p.startsWith("-") ? `./${p}` : p);
};
const most = (v: unknown, n: number): number => (typeof v === "number" && v >= 1 ? Math.min(Math.floor(v), 2000) : n);
const text = (description: string) => ({ type: "string", description }), limit = { type: "number", description: "Most lines to give back" };
const path = text("File or folder (default: the current one)");
const object = (properties: object, required: string[] = []) => ({ type: "object", properties, required });
const SKIP = [".git", "node_modules"];

export const SEARCH: Record<string, Search> = {
  grep: {
    name: "grep", label: "grep", description: "Search the contents of files. Gives back matching lines with file and line number. Leaves out .git, node_modules and binary files.",
    parameters: object({ pattern: text("Extended regular expression (or plain text with literal)"), path, glob: text("Only files with such a name, for example '*.ts'"), ignoreCase: { type: "boolean" }, literal: { type: "boolean" }, context: { type: "number", description: "Lines before and after each match" }, limit }, ["pattern"]),
    command: (a) => `grep -rnI${a.ignoreCase === true ? "i" : ""}${a.literal === true ? "F" : "E"}${typeof a.context === "number" && a.context >= 1 ? ` -C ${Math.min(Math.floor(a.context), 20)}` : ""} ${SKIP.map((s) => `--exclude-dir=${s}`).join(" ")}${typeof a.glob === "string" && a.glob ? ` --include=${quoted(a.glob.replace(/^.*\//, ""))}` : ""} -e ${quoted(String(a.pattern))} -- ${placeOf(a.path)} | cut -c 1-500 | head -n ${most(a.limit, 100)}`,
  },
  find: {
    name: "find", label: "find", description: "Find files by name. Leaves out .git and node_modules.",
    parameters: object({ pattern: text("For example '*.ts' or 'src/**/*.test.ts'"), path, limit }, ["pattern"]),
    command: (a) => {
      const p = String(a.pattern).replace(/^\.?\//, "").replaceAll("**/", "").replaceAll("**", "*");
      return `find ${placeOf(a.path)} ${SKIP.map((s) => `-name ${s} -prune -o`).join(" ")} ${p.includes("/") ? `-path ${quoted(`*/${p}`)}` : `-name ${quoted(p)}`} -print | head -n ${most(a.limit, 500)}`;
    },
  },
  ls: { name: "ls", label: "ls", description: "List a folder, with hidden files. Folders end with /.", parameters: object({ path, limit }), command: (a) => `ls -1Ap ${placeOf(a.path)} | head -n ${most(a.limit, 500)}` },
};
