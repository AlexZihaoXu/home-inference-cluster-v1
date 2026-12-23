#!/usr/bin/env node
// Takes HIC out of pi from a command line: the same as /hic remove in pi. --plan only says what would go.
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Node says that reading TypeScript is an experiment. It isn't news to anyone here.
process.removeAllListeners("warning");

const folder = dirname(fileURLToPath(import.meta.url));
const given = process.env.PI_CODING_AGENT_DIR;
const agentDir = given ? given.replace(/^~(?=$|[\\/])/, homedir()) : join(homedir(), ".pi", "agent");
const args = process.argv.slice(2), has = (/** @type {string} */ a) => args.includes(a);
const known = ["--plan", "--yes", "--plugin", "--keep-copies"];

const help = `Takes HIC out of pi.

  node remove.mjs --plan          says what would go and changes nothing
  node remove.mjs --yes           removes the models, the key and this package

  --plugin        with either: only this package, the models stay
  --keep-copies   with --yes: older copies of auth.json with a key stay`;

const { makePlan, carryOut, tellServer } = await import("./src/remove.ts");
const { goes, plainText, removed } = await import("./src/look.ts");

if (args.some((a) => !known.includes(a)) || has("--plan") === has("--yes")) {
  console.log(help);
  process.exitCode = args.length === 0 || has("--help") || has("-h") ? 0 : 2;
} else {
  // Windows doesn't delete a folder that somebody is in.
  process.chdir(homedir());
  const plan = makePlan(agentDir, folder), what = has("--plugin") ? "plugin" : "all";
  if (has("--plan")) {
    console.log(`This would go, and all else in these files stays:\n\n${plainText(goes(plan, what))}`);
    for (const f of plan.files) if (f.byHand && (what === "all" || f.plugin)) console.log(`\n${f.short} ${f.byHand}, so that one has to be changed by hand.`);
  } else {
    await tellServer(plan);
    const problems = carryOut(plan, what, !has("--keep-copies"));
    console.log(plainText(removed(plan, what, problems, has("--keep-copies"))));
    console.log("  In a running pi, finish with /reload");
    process.exitCode = problems.length > 0 ? 1 : 0;
  }
}
