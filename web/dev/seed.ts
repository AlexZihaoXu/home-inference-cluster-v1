// Seed a dev database with sample chats through the web API (not SQL), so the sidebar looks lived-in.
// Needs the mock node behind the web server (the chats use its /keywords).
//
// It signs in with SEED_EMAIL and SEED_PASSWORD (from the environment) and seeds that account.
//
//   bun web/dev/seed.ts http://100.100.1.3:8490          remove earlier seeded chats, then seed
//   bun web/dev/seed.ts http://100.100.1.3:8490 --clear  only remove earlier seeded chats
//
// Seeded chats are recognised by their titles (SEEDS below); nothing else is touched. The API can't
// back-date chats, so they all get today's date.

const base = (process.argv[2] ?? "").replace(/\/$/, "");
if (!/^https?:\/\//.test(base)) {
  console.error("usage: bun seed.ts <web base URL> [--clear]");
  process.exit(2);
}
const clearOnly = process.argv.includes("--clear");

type Seed = {
  title: string;
  first: string;
  effort?: string;
  pinned?: boolean;
  followUp?: string;
  retry?: boolean; // a second version of the first answer
  edit?: string; // a second version of the first question
  branch?: { title: string; followUp: string }; // a new chat from the first answer
};

const SEEDS: Seed[] = [
  { title: "Planning a small home server", first: "I want to set up a home server. Where do I start? /long", pinned: true },
  { title: "Active users in 7 languages", first: "Show me the same filter in a few languages /code", pinned: true },
  { title: "How HTTPS works", first: "How does HTTPS keep my data private? /explain", branch: { title: "How HTTPS works (branch)", followUp: "Any good quotes about privacy? /quotes" } },
  { title: "Database migration checklist", first: "Give me a plan for migrating our database /lists", retry: true },
  { title: "Token bucket rate limiter", first: "Write a rate limiter in TypeScript /longcode", edit: "Write a per-key rate limiter in TypeScript, with comments /longcode" },
  { title: "A very long chat title that keeps going and going so the sidebar has to scroll it on hover to show all of it", first: "Is a 7-day release-age delay worth it? /short", followUp: "Can you put the options in a table? /table" },
  { title: "Comparing model architectures side by side", first: "Compare a few model architectures /wide" },
  { title: "Hello in many languages 🌍", first: "Say hello in as many scripts as you can /mixed" },
  { title: "City climate table", first: "Make a table of 40 cities with temperatures /longtable" },
  { title: "Markdown formatting cheat sheet", first: "Show me all the inline formatting /format", effort: "none" },
  { title: "FizzBuzz in Python", first: "Just the code: FizzBuzz in Python /codeonly", effort: "none" },
];
const TITLES = new Set([...SEEDS.map((s) => s.title), ...SEEDS.flatMap((s) => (s.branch ? [s.branch.title] : []))]);

let cookie = "";
async function api<T = any>(path: string, method = "GET", body?: unknown): Promise<T> {
  const res = await fetch(base + path, {
    method,
    headers: { cookie, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  cookie = res.headers.get("set-cookie")?.split(";")[0] ?? cookie;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(data)}`);
  return data as T;
}

async function idle(chatId: string): Promise<any> {
  for (let i = 0; i < 1200; i++) {
    const v = await api(`/api/chats/${chatId}`);
    if (!v.run) return v;
    await Bun.sleep(500);
  }
  throw new Error(`chat ${chatId} did not finish`);
}

async function send(chatId: string, text: string, opts: { parentId?: string | null; effort?: string; edit?: boolean } = {}) {
  const r = await api(`/api/chats/${chatId}/messages`, "POST", { text, effort: opts.effort ?? "low", ...(opts.parentId !== undefined ? { parentId: opts.parentId } : {}), ...(opts.edit ? { edit: true } : {}) });
  await idle(chatId);
  return r as { userMessageId: string; messageId: string };
}

async function seedOne(s: Seed) {
  const { chat } = await api("/api/chats", "POST", {});
  const first = await send(chat.id, s.first, { effort: s.effort });
  if (s.retry) {
    await api(`/api/chats/${chat.id}/retry`, "POST", { messageId: first.messageId, effort: s.effort ?? "low" });
    await idle(chat.id);
  }
  if (s.edit) await send(chat.id, s.edit, { parentId: null, edit: true, effort: s.effort });
  if (s.followUp) {
    const v = await api(`/api/chats/${chat.id}`);
    await send(chat.id, s.followUp, { parentId: v.messages.at(-1).id, effort: s.effort });
  }
  // The server titles the chat after the first reply; set ours afterwards so it sticks.
  await api(`/api/chats/${chat.id}`, "PATCH", { title: s.title, ...(s.pinned ? { pinned: true } : {}) });
  if (s.branch) {
    const b = await api(`/api/chats/${chat.id}/branch`, "POST", { messageId: first.messageId });
    const id: string = b.chat?.id ?? b.chatId ?? b.id;
    const v = await api(`/api/chats/${id}`);
    await send(id, s.branch.followUp, { parentId: v.messages.at(-1).id });
    await api(`/api/chats/${id}`, "PATCH", { title: s.branch.title });
  }
  console.log(`seeded: ${s.title}`);
}

const { SEED_EMAIL: email, SEED_PASSWORD: password } = process.env;
if (!email || !password) {
  console.error("set SEED_EMAIL and SEED_PASSWORD");
  process.exit(2);
}
await api("/api/sign-in", "POST", { email, password });
const { chats } = await api<{ chats: Array<{ id: string; title: string | null }> }>("/api/chats");
const old = chats.filter((c) => c.title && TITLES.has(c.title));
for (const c of old) await api(`/api/chats/${c.id}`, "DELETE");
console.log(`removed ${old.length} earlier seeded chat(s); left ${chats.length - old.length} other chat(s) alone`);
if (!clearOnly) {
  // In parallel: each chat has its own run; the mock serves them concurrently.
  const results = await Promise.allSettled(SEEDS.map(seedOne));
  const failed = results.filter((r) => r.status === "rejected") as PromiseRejectedResult[];
  for (const f of failed) console.error("failed:", f.reason instanceof Error ? f.reason.message : f.reason);
  console.log(`seeded ${SEEDS.length - failed.length}/${SEEDS.length} chats (+${SEEDS.filter((s) => s.branch).length} branch)`);
  if (failed.length) process.exitCode = 1;
}
await api("/api/sign-out", "POST", {});

export {}; // a module, for top-level await
