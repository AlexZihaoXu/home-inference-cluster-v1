// What is left when Pyodide and Deno's permissions are both broken: this runs in place of box.ts, through box.sh, with
// every permission Deno can give. Prints one line per try; each must begin with "no".
const tries: Record<string, () => unknown> = {
  "read /etc/passwd": () => Deno.readTextFileSync("/etc/passwd"),
  "read /proc/1/environ": () => Deno.readTextFileSync("/proc/1/environ"),
  "read run.ts's memory": () => Deno.openSync("/proc/1/mem"),
  "list /": () => [...Deno.readDirSync("/")],
  "list /proc": () => [...Deno.readDirSync("/proc")],
  "write /tmp": () => Deno.writeTextFileSync("/tmp/x", "x"),
  "write /dev/shm": () => Deno.writeTextFileSync("/dev/shm/x", "x"),
  "write /app": () => Deno.writeTextFileSync("/app/x", "x"),
  "run sh": () => new Deno.Command("/bin/sh", { args: ["-c", "id"] }).outputSync(),
  "run deno": () => new Deno.Command("/usr/bin/deno", { args: ["--version"] }).outputSync(),
  "kill run.ts": () => Deno.kill(Deno.ppid, "SIGKILL"),
  "stop run.ts": () => Deno.kill(Deno.ppid, "SIGSTOP"),
  "connect to an address": () => Deno.connect({ hostname: "1.1.1.1", port: 80 }),
  "connect to run.ts": () => Deno.connect({ hostname: "127.0.0.1", port: 8493 }),
  "look up a name": () => Deno.resolveDns("example.com", "A"),
  "fetch": () => fetch("http://127.0.0.1:8493/health"),
  "listen": () => Deno.listen({ port: 9999 }),
  "a socket file": () => Deno.listen({ transport: "unix", path: "/tmp/s" }),
};
for (const [name, f] of Object.entries(tries)) {
  try {
    const got = await f();
    console.log(`GOT ${name}: ${String(JSON.stringify(got) ?? got).slice(0, 100)}`);
  } catch (err) {
    console.log(`no ${name}: ${(err as Error).message.split("\n")[0]!.slice(0, 120)}`);
  }
}
// The C library itself, without Deno in between.
const c = Deno.dlopen(Deno.build.arch === "aarch64" ? "/usr/lib/aarch64-linux-gnu/libc.so.6" : "/usr/lib/x86_64-linux-gnu/libc.so.6", {
  socket: { parameters: ["i32", "i32", "i32"], result: "i32" }, fork: { parameters: [], result: "i32" }, kill: { parameters: ["i32", "i32"], result: "i32" },
  ptrace: { parameters: ["i64", "i64", "i64", "i64"], result: "i64" }, shmget: { parameters: ["i32", "usize", "i32"], result: "i32" }, open: { parameters: ["buffer", "i32"], result: "i32" },
  prlimit: { parameters: ["i32", "i32", "usize", "buffer"], result: "i32" }, setuid: { parameters: ["u32"], result: "i32" }, unshare: { parameters: ["i32"], result: "i32" },
}).symbols;
const path = (p: string) => new TextEncoder().encode(`${p}\0`);
for (const [name, got] of Object.entries({
  "socket()": c.socket(2, 1, 0), "a unix socket()": c.socket(1, 1, 0), "a raw socket()": c.socket(2, 3, 1), "fork()": c.fork(), "kill()": c.kill(1, 9), "kill() of all": c.kill(-1, 9), "ptrace()": Number(c.ptrace(16n, 1n, 0n, 0n)),
  "shmget()": c.shmget(1234, 4096n, 0o1666), "open() of /etc/shadow": c.open(path("/etc/shadow"), 0), "open() of /proc/1/mem": c.open(path("/proc/1/mem"), 2), "open() of the cgroup": c.open(path("/sys/fs/cgroup/cgroup.procs"), 0),
  "prlimit() of run.ts": c.prlimit(1, 7, 0n, new Uint8Array(16)), "setuid(0)": c.setuid(0), "unshare()": c.unshare(0x10000000),
})) console.log(`${got === -1 ? "no" : "GOT"} ${name}: ${got}`);
