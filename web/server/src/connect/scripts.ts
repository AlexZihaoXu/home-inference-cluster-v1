// GET /connect.sh and /connect.ps1: the scripts that set up a coding agent on someone's computer (docs/api.md). For anyone,
// and the same for everyone but for three texts: the app's name, the address it was asked at, and what that server is called in
// the agents' settings. Nothing secret is in them. GET /connect-pi.txt: the packages for pi that they install, all of it as text;
// they have its version, its hash and the names of its files.

import type { Config } from "../config.ts";
import { providerId } from "../outside/setup.ts";
import ps1 from "./connect.ps1" with { type: "text" };
import sh from "./connect.sh" with { type: "text" };
import { piPackage } from "./pi-package.ts" with { type: "macro" };

const PACKAGE = piPackage();
const PACKAGE_SHA = new Bun.CryptoHasher("sha256").update(PACKAGE.text).digest("hex");

/** The address the app was reached at. Null when the Host header isn't one: with no `allowed_hosts` in the config anything
 * gets this far, and this ends up in a script. */
export function addressOf(req: Request, https: boolean): string | null {
  const host = req.headers.get("host") ?? "";
  return /^([A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?|\[[0-9A-Fa-f:.]{2,45}\])(:\d{1,5})?$/.test(host) ? `${https ? "https" : "http"}://${host}` : null;
}

/** As the inside of a text in single quotes, on one line. */
const plain = (s: string) => s.replace(/[\p{C}\u2028\u2029]+/gu, " ").trim();
export const forBash = (s: string): string => plain(s).replaceAll("'", `'\\''`);
/** PowerShell takes the curly ones for quotes too. */
export const forPowerShell = (s: string): string => plain(s).replace(/['\u2018-\u201b]/g, "$&$&");

const SCRIPTS: Record<string, { text: string; quoted: (s: string) => string }> = {
  "/connect.sh": { text: sh, quoted: forBash },
  "/connect.ps1": { text: ps1, quoted: forPowerShell },
};

/** The script at this path; null when there is none. */
export function connectScript(req: Request, path: string, config: Pick<Config, "https" | "productName">): Response | null {
  const headers = { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" };
  if (path === "/connect-pi.txt") return new Response(PACKAGE.text, { headers });
  const script = Object.hasOwn(SCRIPTS, path) ? SCRIPTS[path]! : null;
  if (!script) return null;
  const address = addressOf(req, config.https);
  if (!address) return new Response("This server doesn't answer under this name.\n", { status: 421, headers });
  const texts: Record<string, string> = { ADDRESS: address, PRODUCT: config.productName, ID: providerId(address), VERSION: PACKAGE.version, SHA: PACKAGE_SHA, FILES: PACKAGE.files.join(" "), FOLDERS: PACKAGE.folders.join(" ") };
  const filled = script.text.replace(/@@(ADDRESS|PRODUCT|ID|VERSION|SHA|FILES|FOLDERS)@@/g, (_, what) => script.quoted(texts[what]!));
  return new Response(filled, { headers });
}
