// The way it goes on Windows, with stand-ins: the platform's name, and a taskkill.exe that ends a process and its children. That real
// Windows does the same is tried on one.

import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const INSIDE = `
Object.defineProperty(process, "platform", { value: "win32" });
const { Programs, sleep } = await import(process.env.PROGRAMS);
const all = new Programs(), said = [];
all.on = { ended: (p) => said.push([p.id, p.why]) };
const shell = { shell: "/bin/bash", args: ["-c", ': "\${PI_BASH_COMMAND?}"; eval -- "unset PI_BASH_COMMAND; $PI_BASH_COMMAND"'], commandTransport: "env" };
const start = (command, how) => { const p = all.start({ command, run: command, cwd: "/", env: process.env, shell }); if (how) all.background(p, how); return p; };
const until = async (f) => { for (let i = 0; i < 300; i++, await sleep(20)) if (f()) return; throw new Error("timed out"); };
const alive = (n) => { try { process.kill(n, 0); return true; } catch { return false; } };
const a = start("echo $$ [$PI_BASH_COMMAND]; sleep 61 & echo $!; wait", "asked");
await until(() => all.last(a, 9).length === 2);
const child = Number(all.last(a, 9)[1]), first = all.last(a, 9)[0].endsWith(" []"), slash = !a.log.includes("\\\\");
const done = await all.stop(a, "stopped");
await sleep(50);
// A command that leaves something behind: it ends all the same, and says that it can't be followed.
const b = start("sleep 3 & echo hi"), t = Date.now(), r = await all.wait(b), took = Date.now() - t;
// taskkill that doesn't work
process.env.SystemRoot = "/no/such/folder";
const c = start("sleep 7", "asked"), failed = await all.stop(c, "stopped"), still = [c.ended, c.stopping];
process.kill(c.child.pid, "SIGKILL");
await until(() => c.ended);
console.log(JSON.stringify({ first, slash, done, why: a.why, child: alive(child), left: r.left, lost: b.lost, code: b.code, quick: took < 3000, failed, still, end: c.why, said }));
process.exit(0);
`;

test("programs are ended by taskkill, by its whole path, and the end is when the shell ends", async () => {
  const root = mkdtempSync(join(tmpdir(), "hic-windows-")), exe = join(root, "System32", "taskkill.exe");
  mkdirSync(join(root, "System32"));
  writeFileSync(exe, '#!/bin/bash\n[ "$1 $2 $3" = "/F /T /PID" ] || exit 1\ntree() { echo "$1"; for c in $(ps -A -o pid=,ppid= | awk -v p="$1" \'$2 == p { print $1 }\'); do tree "$c"; done; }\nkill -9 $(tree "$4")\n');
  chmodSync(exe, 0o755);
  writeFileSync(join(root, "inside.ts"), INSIDE);
  const p = Bun.spawn([process.execPath, join(root, "inside.ts")], { env: { ...process.env, SystemRoot: root, PROGRAMS: join(import.meta.dir, "../hic-background-tasks/src/programs.ts") }, stdout: "pipe", stderr: "pipe" });
  const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  rmSync(root, { recursive: true });
  expect(err).toBe("");
  expect(JSON.parse(out)).toEqual({ first: true, slash: true, done: true, why: "stopped", child: false, left: false, lost: true, code: 0, quick: true, failed: false, still: [null, null], end: "exit", said: [["bg-1", "stopped"], ["bg-2", "exit"]] });
}, 20_000);
