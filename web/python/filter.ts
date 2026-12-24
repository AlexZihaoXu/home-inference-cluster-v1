// Writes the seccomp filter for box.sh: the system calls that a run never needs and that would lead out of its process.
// Docker's own filter applies as well. Run when the image is built: deno run --allow-write=. filter.ts <file>

const EPERM = 1, ENOSYS = 38;
const KILL = 0x80000000, ALLOW = 0x7fff0000, ERRNO = 0x00050000;
const CLONE_THREAD = 0x00010000;

/** Refused: [x86_64, arm64], null where there is none. */
const REFUSED: Record<string, [number | null, number | null]> = {
  // The network, and sockets of any kind.
  socket: [41, 198], connect: [42, 203], bind: [49, 200], listen: [50, 201], accept: [43, 202], accept4: [288, 242],
  io_uring_setup: [425, 425], io_uring_enter: [426, 426], io_uring_register: [427, 427],
  // Other processes. (clone is below.)
  fork: [57, null], vfork: [58, null], kill: [62, 129], tkill: [200, 130], tgkill: [234, 131],
  rt_sigqueueinfo: [129, 138], rt_tgsigqueueinfo: [297, 240], ptrace: [101, 117],
  process_vm_readv: [310, 270], process_vm_writev: [311, 271], process_madvise: [440, 440],
  pidfd_open: [434, 434], pidfd_getfd: [438, 438], pidfd_send_signal: [424, 424],
  setpriority: [141, 140], ioprio_set: [251, 30],
  // Memory that outlives the process, where one run could leave something for another.
  shmget: [29, 194], shmat: [30, 196], semget: [64, 190], msgget: [68, 186], mq_open: [240, 180],
  add_key: [248, 217], request_key: [249, 218], keyctl: [250, 219],
  // What Docker refuses anyway.
  unshare: [272, 97], setns: [308, 268], mount: [165, 40], umount2: [166, 39], bpf: [321, 280], perf_event_open: [298, 241], userfaultfd: [323, 282],
};

const [i, arch, clone, clone3, prlimit] = Deno.build.arch === "x86_64" ? [0, 0xc000003e, 56, 435, 302] as const : [1, 0xc00000b7, 220, 435, 261] as const;

const out: number[] = [];
const add = (code: number, jt: number, jf: number, k: number) => out.push(code & 255, code >> 8, jt, jf, k & 255, (k >>> 8) & 255, (k >>> 16) & 255, k >>> 24);
const load = (offset: number) => add(0x20, 0, 0, offset);
const give = (what: number) => add(0x06, 0, 0, what);
/** `then` is for this value only; it ends with a decision. */
const when = (value: number, then: number[]) => (add(0x15, 0, then.length, value), then.forEach(give));

load(4); // the architecture
add(0x15, 1, 0, arch);
give(KILL);
load(0); // which call
if (i === 0) { add(0x35, 0, 1, 0x40000000); give(KILL); } // the x32 calls have numbers of their own
for (const nrs of Object.values(REFUSED)) if (nrs[i] !== null) when(nrs[i]!, [ERRNO | EPERM]);
when(clone3, [ERRNO | ENOSYS]); // its flags can't be seen here; the C library then takes clone
// Threads yes, processes no.
add(0x15, 0, 4, clone);
load(16);
add(0x45, 1, 0, CLONE_THREAD);
give(ERRNO | EPERM);
give(ALLOW);
// Its own limits yes, those of others no.
add(0x15, 0, 4, prlimit);
load(16);
add(0x15, 1, 0, 0);
give(ERRNO | EPERM);
give(ALLOW);
give(ALLOW);

Deno.writeFileSync(Deno.args[0]!, new Uint8Array(out));
