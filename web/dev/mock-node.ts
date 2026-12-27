// A tiny OpenAI-compatible stand-in for the compute node, for UI work without a GPU.
//
// It follows docs/node-api.md where the web server cares: bearer key, GET /healthz, GET /v1/models,
// POST /v1/chat/completions with SSE (reasoning_content, then content), reasoning_effort, stop on
// client disconnect, a usage chunk with stream_options.include_usage (usage, timings and the applied
// reasoning_effort, like the real node), and the error shape. Token counts are the mock's own chunks;
// prompt tokens are estimated from the text (~4 characters a token), with a small prefix cache so
// follow-up turns report cached tokens. Timings are the mock's real elapsed times (at test speeds,
// where it doesn't pause to read the prompt, prompt_ms is the modelled ~1,500 tok/s instead).
//
// Run: MOCK_NODE_KEY=... (or MOCK_NODE_KEY_FILE=path) bun web/dev/mock-node.ts [--host 127.0.0.1] [--port 8491]
// Samples: web/dev/samples.ts. Put a keyword in the message ("/table", "/code", "/long", "/error", …);
// "/help" lists them; other messages rotate through the library.
// Tools: when the request carries `tools`, "/search" makes the mock call web_search (streamed as
// delta.tool_calls with finish_reason "tool_calls", like the real node), and "/read" searches, then
// opens the first result with open_page; after the tool results come back it answers citing the
// links it got. "/many" makes 26 calls in one go (three links not from results), then 8 more.
// The file scenarios ("/file", "/doc", "/deletefile", …) and the questions to the person ("/ask", "/location", …) are in file-samples.ts. "/call NAME {json}" calls any tool of the
// request with these arguments, then says what came back: for other programs (coding agents) with tools of their own.
// Very long replies ("/big-code size=200 live=3000", …) are in long-samples.ts.
// The tools themselves run in the web server (real or stub, per its web_tools).
// Speed: MOCK_TOKENS_PER_S (default 80, ±30% jitter), MOCK_SLOW_TOKENS_PER_S (default 4, for "/slow"),
// MOCK_STALL_S (default 15, for "/stall"), MOCK_THINK_SCALE (scales thinking length, default 1).
// Long replies pause and go on like the real node's (pause_after, resume_id, DELETE). MOCK_SLOTS (default 2) is what
// /v1/models says; the mock doesn't enforce it, it counts: GET /mock gives how many wrote at once at most, and what's
// paused. POST /mock {"forget":true} loses the paused replies (a restart), {"busy":n} answers the next n requests with
// 429 queue_full, {"pause":false} ignores pause_after (an older node).
//
// Several of them at once make a small platform. MOCK_NAME, MOCK_MODEL (its only model then), MOCK_LEVELS ("none,low", or "none,minimal,low,high,xhigh"), MOCK_EFFORT (the default of them),
// MOCK_IMAGES=0, MOCK_TOOLS=0, MOCK_CONTEXT tell them apart. With MOCK_ADMIN_KEY it has the admin API (mock-admin.ts), and
// with MOCK_WEB_KEY that key may use the web proxy, which answers every request with a small page. MOCK_PROXY_ONLY=1: no
// engine at all. POST /mock also takes {"allow":false} (this address isn't let in), {"hang":true} (answers nothing any
// more, like a machine that was switched off), {"dieAfter":n} (the next reply breaks off after n tokens; 0: before the
// first), {"refuse":"engine_error"} (answers the next request with this error), {"trip":true} (the watchdog).
//
// It remembers conversations like the real node (docs/node-api.md, "Sending only what's new"), without its limits; MOCK_THREADS=0:
// an older node that can't. GET /mock says how many messages it has, how many bytes and messages came with the last request, and
// how often it didn't know one. POST /mock {"forgetThreads":true} loses them.
//
// It forgets a conversation when it's told to (`keep`, DELETE /v1/conversations/{id}) and refuses it from then on;
// MOCK_FORGET=0: an older node, which ignores all that. GET /mock says what it still knows by its id (`kept`) and what it has
// forgotten when told to (`forgotten`, in that order). POST /mock {"refuseForget":["not_forgotten","id"]} answers that with this
// error, for one id or (without it) for all; {"restart":true} starts the node anew, which takes MOCK_LOAD_S.

import { FILE_PLANS } from "./file-samples.ts";
import { longReply } from "./long-samples.ts";
import { MockEngine } from "./mock-admin.ts";
import { HELP, SAMPLES, THINK_FILLER, type Sample } from "./samples.ts";
import { next, START } from "../server/src/nodes/threads.ts";
import { elementsOf } from "../server/src/outside/slices.ts";

const args = new Map<string, string>();
for (let i = 2; i < Bun.argv.length; i += 2) args.set(Bun.argv[i]!.replace(/^--/, ""), Bun.argv[i + 1] ?? "");

const host = args.get("host") ?? process.env.MOCK_HOST ?? "127.0.0.1";
const port = Number(args.get("port") ?? process.env.MOCK_PORT ?? 8491);
const keyFile = process.env.MOCK_NODE_KEY_FILE;
const key = (keyFile ? await Bun.file(keyFile).text() : (process.env.MOCK_NODE_KEY ?? "")).trim();
const tokensPerS = Number(process.env.MOCK_TOKENS_PER_S ?? 80);
const slowTokensPerS = Number(process.env.MOCK_SLOW_TOKENS_PER_S ?? 4);
const stallS = Number(process.env.MOCK_STALL_S ?? 15);
const slots = Number(process.env.MOCK_SLOTS ?? 2);
const name = process.env.MOCK_NAME ?? "mock-node";
const flag = (v: string | undefined, or: boolean) => (v === undefined ? or : v === "1");
const secret = async (what: string) => (process.env[`${what}_FILE`] ? await Bun.file(process.env[`${what}_FILE`]!).text() : (process.env[what] ?? "")).trim();
const adminKey = await secret("MOCK_ADMIN_KEY");
const webKey = await secret("MOCK_WEB_KEY");
const proxyOnly = flag(process.env.MOCK_PROXY_ONLY, false);
const canRemember = flag(process.env.MOCK_THREADS, true);
const canForget = flag(process.env.MOCK_FORGET, true);
const tellsLive = flag(process.env.MOCK_LIVE, true);
// Prompt-reading delay and the odd hiccup only at realistic speeds; tests run at >= 1000 tok/s.
const realistic = tokensPerS < 1000;
const thinkScale = Number(process.env.MOCK_THINK_SCALE ?? process.env.MOCK_THINK_WORDS ?? 1);

if (key.length < 16) {
  console.error("mock-node: set MOCK_NODE_KEY (at least 16 characters)");
  process.exit(2);
}

export const MODEL_ID = process.env.MOCK_MODEL ?? "mock-nemochonk_mxfp4";
type Level = "none" | "minimal" | "low" | "high" | "xhigh";
const LEVELS = (process.env.MOCK_LEVELS ?? "none,low,high,xhigh").split(",") as Level[];
const DEFAULT = (process.env.MOCK_EFFORT as Level | undefined) ?? (LEVELS.includes("low") ? "low" : LEVELS[0]!);

const engine = new MockEngine({
  slots, ctx: Number(process.env.MOCK_CONTEXT ?? 204800), loadMs: Number(process.env.MOCK_LOAD_S ?? 6) * 1000, maxCtx: Number(process.env.MOCK_MAX_CTX ?? 400_000),
  proxyOnly, busy: () => state.writing, first: process.env.MOCK_ENGINE_STATE, stopped: () => paused.clear(),
});

function modelInfo() {
  return {
    id: MODEL_ID,
    object: "model",
    created: 1766300000,
    owned_by: name,
    status: engine.state === "ready" ? "ready" : "unavailable",
    max_context: Math.max(...engine.sizes),
    slots: engine.sizes.length,
    capabilities: { thinking: true, tools: flag(process.env.MOCK_TOOLS, true), images: flag(process.env.MOCK_IMAGES, true) },
    thinking: { levels: LEVELS, default: DEFAULT, can_disable: LEVELS.includes("none") },
    defaults: { max_tokens: 16384, reasoning_effort: DEFAULT, temperature: 1.0 },
    fingerprint: "fp_mock000000000000",
  };
}

/** A second model that is listed but not running. */
const SMALL = {
  ...modelInfo(), id: "mock-mini_q8", status: "unavailable", max_context: 32768,
  capabilities: { thinking: false, tools: true, images: false }, thinking: { levels: [] }, defaults: { max_tokens: 4096, temperature: 1.0 }, fingerprint: "fp_mock000000000001",
};

function error(status: number, code: string, message: string, type = "invalid_request_error", more: object = {}) {
  return Response.json(
    { error: { code, type, message, param: null, request_id: `req_${crypto.randomUUID().slice(0, 12)}`, ...more } },
    { status, headers: status === 401 ? { "WWW-Authenticate": "Bearer" } : {} },
  );
}

/** What the request's key is for; null: none that is known. */
function keyOf(req: Request): "inference" | "admin" | "web" | null {
  const h = req.headers.get("authorization") ?? "";
  const given = Buffer.from(h.startsWith("Bearer ") ? h.slice(7) : "");
  const is = (k: string) => k !== "" && given.length === k.length && crypto.timingSafeEqual(given, Buffer.from(k));
  return is(adminKey) ? "admin" : is(webKey) ? "web" : is(key) ? "inference" : null;
}

function mapEffort(raw: unknown): Level {
  const v = typeof raw === "string" ? raw : DEFAULT;
  if (v === "max") return "xhigh";
  if (v === "medium") return "high";
  return LEVELS.includes(v as Level) ? (v as Level) : LEVELS.includes("low") ? "low" : LEVELS[0]!;
}

type Part = { type: string; text?: string };
type Msg = { role: string; content: string | Part[] | null; tool_calls?: Array<{ function?: { name?: string } }> };

type ToolPlan = { calls: Array<{ name: string; args: Record<string, unknown> }>; say?: string } | { answer: string };

/** "/search" and "/read": which tool to call next, or the final answer once the results are in. */
function toolPlan(messages: Msg[], userText: string): ToolPlan | null {
  const wantsMany = /(^|\s)\/many\b/i.test(userText);
  const wantsRead = /(^|\s)\/read\b/i.test(userText);
  const wantsSearch = wantsMany || wantsRead || /(^|\s)\/search\b/i.test(userText);
  if (!wantsSearch) return null;
  // Tool results since the last user message.
  let i = messages.length - 1;
  while (i >= 0 && messages[i]!.role !== "user") i--;
  const after = messages.slice(i + 1);
  const results = after.filter((m) => m.role === "tool").map((m) => (typeof m.content === "string" ? m.content : ""));
  const opened = after.some((m) => m.tool_calls?.some((c) => c.function?.name === "open_page"));
  const query = userText.replace(/(^|\s)\/(search|read|one|many)\b/gi, " ").replace(/\s+/g, " ").trim() || "latest news";
  // "/many": a link that wasn't in any results (not opened), 23 searches and 2 page reads of the same kind; then a word in
  // between, and 8 more searches.
  if (wantsMany && results.length === 0) {
    return {
      calls: [
        { name: "open_page", args: { url: "https://example.com/not-in-results" } },
        ...Array.from({ length: 23 }, (_, k) => ({ name: "web_search", args: { query: `${query} part ${k + 1}` } })),
        { name: "open_page", args: { url: "https://example.com/one" } },
        { name: "open_page", args: { url: "https://example.com/two" } },
      ],
    };
  }
  if (wantsMany && results.length === 26) return { calls: Array.from({ length: 8 }, (_, k) => ({ name: "web_search", args: { query: `${query} again ${k + 1}` } })), say: "Two of them don't agree, so I'm looking for a third source." };
  if (results.length === 0) return { calls: [{ name: "web_search", args: { query: query.slice(0, 120) } }] };
  const urls = [...results.join("\n").matchAll(/^\s*URL: (\S+)/gm)].map((m) => m[1]!);
  // Source numbers as the server gives them ("[S3] Title" in a search, "Source: [S3]" on a page).
  const ids = [...new Set([...results.join("\n").matchAll(/^\s*(?:Source: )?\[(S\d+)\]/gm)].map((m) => m[1]!))];
  if (wantsRead && !opened && urls[0]) return { calls: [{ name: "open_page", args: { url: urls[0] } }], say: "The first result looks the most relevant, so I'll read it before answering." };
  const failed = results.some((r) => /^(This URL can't|Opening the page failed|The search failed|Search is not available)/.test(r));
  // Citations the way the real model writes them: by number, alone or several at once.
  const cite = (...ks: number[]) => {
    const list = ks.map((k) => ids[k]).filter(Boolean);
    return list.length ? ` [${list.join(", ")}]` : "";
  };
  const one = /(^|\s)\/one\b/i.test(userText); // "/one": cite one link
  // Chips like ChatGPT's: after the sentence, list or table a source backs; a table with number columns.
  const answer = failed && urls.length === 0
    ? "I couldn't get anything from the web this time, so this answer is from memory only."
    : [
        `Here is what I found about **${query}**${opened ? ", after reading the first page" : ""}. The results agree on the main point.${cite(0)}`,
        "",
        ...(one ? [] : [
          `The most recent one adds a detail from this week, and the page I read gives the background in more depth.${cite(1, 2)}`,
          "",
          `For the details, see [the full write-up](${urls[1] ?? "https://example.org/write-up"}), which is a normal link that keeps its words.`,
          "",
          "| Option | Price | Change | Notes |",
          "|---|---|---|---|",
          "| Basic plan | $9.99 | +12% | Monthly, one user |",
          "| Team plan | $1,249.00 | −3.5% | Yearly, up to 10 users |",
          "| Enterprise | — | 0% | Ask for a quote |",
          "",
          (ids[2] ? `[${ids[2]}][${ids[0]}]` : cite(0).trim()),
          "",
          "```bash",
          "curl -s https://example.org/api",
          "```" + (ids[1] ? `[${ids[1]}]` : ""),
          "",
          `See also [the plain example page](https://example.org/plain-link) for a link that isn't a source.`,
        ]),
      ].join("\n");
  return { answer };
}

/** "/call bash {"command":"date"}": that call, then its result. */
function anyPlan(messages: Msg[], userText: string): ToolPlan | null {
  const m = /(?:^|\s)\/call (\S+) (\{.*\})/.exec(userText);
  if (!m) return null;
  const last = messages.findLast((x) => !fromTool(x))!;
  if (last.role !== "tool") return { calls: [{ name: m[1]!, args: JSON.parse(m[2]!) as Record<string, unknown> }] };
  return { answer: `The tool said: ${typeof last.content === "string" ? last.content : (last.content ?? []).map((p) => p.text ?? "").join("")}` };
}

/** A file scenario: the next round of calls, by how many the reply has had, then the answer. */
function filePlan(messages: Msg[], userText: string): ToolPlan | null {
  const plan = FILE_PLANS.find((p) => new RegExp(`(^|\\s)${p.key}(?![\\w-])`, "i").test(userText));
  if (!plan) return null;
  let i = messages.length - 1;
  while (i >= 0 && (messages[i]!.role !== "user" || fromTool(messages[i]!))) i--;
  const round = plan.rounds[messages.slice(i + 1).filter((m) => m.role === "assistant").length];
  // ({link}: the one that the last tool gave.)
  return round ?? { answer: plan.answer.replace("{link}", () => /\S*\/d\/\w+/.exec(JSON.stringify(messages.at(-1)?.content ?? "").slice(1))?.[0] ?? "") };
}

/** After a question to the person (ask_user, ask_location) their message is the answer to it. */
function answered(messages: Msg[], text: string): ToolPlan | null {
  const at = messages.findLastIndex((m) => m.role === "user" && !fromTool(m));
  const call = messages.slice(0, at).findLast((m) => m.role === "assistant")?.tool_calls?.[0]?.function?.name;
  if (messages[at - 1]?.role !== "tool" || /(^|\s)\/\w/.test(text)) return null;
  if (call === "ask_user") return { answer: `**${text}** it is. I'll plan with that.` };
  if (call !== "ask_location") return null;
  const near = /(?:near|from) ([^,]+),/.exec(text)?.[1];
  return { answer: near ? `There are three pharmacies near **${near}**, and one of them is open until late.` : text.startsWith("I don't want") ? "No problem. Most towns have a pharmacy with night duty, and its address hangs on the door of every other one." : `In **${text}** there are two pharmacies in the centre.` };
}

/** Pictures that a tool showed come after its answer, in a message of their own (pi's words): not something a person said. */
const fromTool = (m: Msg) => m.role === "user" && Array.isArray(m.content) && /^Attached image\(s\) from tool result/.test(m.content[0]?.text ?? "");

/** Without what the web app says in front of it (server/src/accounts/clock.ts). */
const own = (text: string) => text.replace(/^<system-note>[^]*?<\/system-note>\s*/, "");
function lastUserText(messages: Msg[]): { text: string; images: number } {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role !== "user" || fromTool(m)) continue;
    if (typeof m.content === "string") return { text: own(m.content), images: 0 };
    const parts = m.content ?? [];
    return {
      text: own(parts.filter((p) => p.type === "text").map((p) => p.text ?? "").join(" ")),
      images: parts.filter((p) => p.type === "image_url").length,
    };
  }
  return { text: "", images: 0 };
}

// MOCK_REPLAY: a JSON file { "name": "answer", … } with answers of the real model; "/r-name" plays one.
if (process.env.MOCK_REPLAY) {
  for (const [name, answer] of Object.entries((await Bun.file(process.env.MOCK_REPLAY).json()) as Record<string, string>)) {
    // "/f-name" writes the answer's app as a file instead.
    const app = /<app[^>]*>\n?([\s\S]*)<\/app>/.exec(answer)?.[1];
    if (app) FILE_PLANS.push({ key: `/f-${name}`, about: "replay", rounds: [{ calls: [{ name: "write", args: { path: `${name}.html`, content: app, versions: true } }] }], answer: "Done." });
    SAMPLES.push({ key: `/r-${name}`, about: "replay", titles: [name], think: ["Replaying a recorded answer."], answer, rotate: false });
  }
}

const rotation = SAMPLES.filter((s) => s.rotate);
let turn = 0; // rotation position for messages without a keyword
let titleTurn = 0;

/** The sample whose keyword appears in the text ("/table" doesn't match "/longtable"). */
function keywordSample(text: string): Sample | "help" | null {
  const has = (k: string) => new RegExp(`(^|[^\\w/])${k.replace("/", "\\/")}(?![\\w])`, "i").test(text);
  if (has("/help")) return "help";
  return SAMPLES.find((s) => has(s.key)) ?? null;
}

function isTitleRequest(text: string): boolean {
  return /short title|title \(2 to 6 words\)|title for (this|a) conversation/i.test(text);
}

/** A plausible title: from the keyword in the first user message, else by matching the answer excerpt. */
function titleFor(text: string): string {
  const user = /User:\s*([\s\S]*?)\n\s*\nAssistant:/.exec(text)?.[1] ?? "";
  const assistant = /Assistant:\s*([\s\S]*)$/.exec(text)?.[1]?.trim() ?? "";
  const byKey = keywordSample(user);
  const sample =
    (byKey && byKey !== "help" ? byKey : null) ??
    SAMPLES.find((s) => s.answer && assistant && s.answer.slice(0, 40) === assistant.replace(/^_\(.*?\)_\s*/, "").slice(0, 40));
  if (byKey === "help") return "Mock node keywords";
  if (sample) return sample.titles[titleTurn++ % sample.titles.length]!;
  const words = user.replace(/[^\p{L}\p{N} ]/gu, " ").split(/\s+/).filter((w) => w.length > 2).slice(0, 5);
  return words.length ? words.map((w) => w[0]!.toUpperCase() + w.slice(1)).join(" ") : "New conversation";
}

const THINK_WORDS: Record<Level, number> = { none: 0, minimal: 30, low: 60, high: 350, xhigh: 1100 };
const ORDER: Level[] = ["none", "minimal", "low", "high", "xhigh"];

function thinkingFor(sample: Sample, level: Level, text: string, images: number): string {
  if (level === "none") return "";
  const effective = sample.thinkAtLeast && ORDER.indexOf(sample.thinkAtLeast) > ORDER.indexOf(level) ? sample.thinkAtLeast : level;
  const target = Math.round(THINK_WORDS[effective] * thinkScale);
  const paras = [
    `The user wrote: "${text.slice(0, 80)}${text.length > 80 ? "…" : ""}".`,
    ...(images ? [`There ${images === 1 ? "is one image" : `are ${images} images`} attached; I should mention it.`] : []),
    ...sample.think,
  ];
  let words = paras.join(" ").split(/\s+/).length;
  for (let i = 0; words < target; i++) {
    const p = THINK_FILLER[i % THINK_FILLER.length]!;
    paras.push(i < THINK_FILLER.length ? p : `Going over it once more: ${p[0]!.toLowerCase()}${p.slice(1)}`);
    words += p.split(/\s+/).length;
  }
  return paras.join("\n\n");
}

// Token-like chunks (a few characters each, CJK one or two characters), so half-finished Markdown
// (an open code fence, half a table row) shows up mid-stream the way it does with the real node.
const TOKEN_RE = /\s*[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]{1,2}|\s*[\p{L}\p{M}]{1,6}|\s*\p{N}{1,3}|\s*[^\s\p{L}\p{M}\p{N}]|\s+/gu;
export function tokens(s: string): string[] {
  return s.match(TOKEN_RE) ?? [];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---- prompt tokens and a pretend prefix cache ----

const IMAGE_TOKENS = 380; // a 512 × 512 image (docs/node-api.md, Images)
function messageTokens(m: Msg): number {
  if (typeof m.content === "string") return 4 + Math.ceil(m.content.length / 4);
  const parts = m.content ?? [];
  return 4 + parts.reduce((n, p) => n + (p.type === "image_url" ? IMAGE_TOKENS : Math.ceil((p.text ?? "").length / 4)), 0);
}
const prefixKey = (ms: Msg[]) => Bun.hash(JSON.stringify(ms.map((m) => [m.role, m.content]))).toString(36);
const seenPrefixes = new Map<string, true>(); // insertion order = age
function cachedTokens(messages: Msg[]): number {
  for (let i = messages.length - 1; i > 0; i--) {
    if (seenPrefixes.has(prefixKey(messages.slice(0, i)))) return messages.slice(0, i).reduce((n, m) => n + messageTokens(m), 0);
  }
  return 0;
}
/** Remember every prefix of this conversation, with the reply, as the engine's cache would. */
function rememberPrefixes(messages: Msg[], answer: string) {
  const all: Msg[] = [...messages, { role: "assistant", content: answer }];
  for (let i = 1; i <= all.length; i++) seenPrefixes.set(prefixKey(all.slice(0, i)), true);
  while (seenPrefixes.size > 5000) seenPrefixes.delete(seenPrefixes.keys().next().value!);
}
const round1 = (x: number) => Math.round(x * 10) / 10;
const PROMPT_TOKENS_PER_S = 1500; // the real node reads ~1,450 tok/s (docs/node-api.md, /v1/node/load)

// ---- pausing ----

/** "/turns": a request is turned away (429 queue_full) until its time, then taken. */
const later = new Map<string, number>();
function notYet(key: string, wait: number): boolean {
  const at = later.get(key) ?? Date.now() + wait;
  later.set(key, at);
  if (Date.now() < at) return true;
  later.delete(key);
  return false;
}
const FULL = () => error(429, "queue_full", "all slots are busy and the queue is full", "rate_limit_error");

/** Paused replies: called with the next response to go on in. */
const paused = new Map<string, (out: ReadableStreamDefaultController, signal: AbortSignal, pauseAfter: number) => void>();
const state = { writing: 0, most: 0, busy: 0, pause: true, allow: true, hang: false, dieAfter: -1, refuse: "", chats: 0, web: 0, unknown: 0, bytes: 0, messages: 0, refuseForget: null as [code: string, id?: string] | null };
const SSE = { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" };

function resume(req: Request, body: Record<string, unknown>): Response {
  if (body.messages !== undefined || body.stream !== true) return error(400, "invalid_request", "resume_id goes with stream, without messages");
  const id = String(body.resume_id);
  const go = paused.get(id);
  if (go && later.has(id) && notYet(id, 0)) return FULL();
  paused.delete(id);
  if (!go) {
    const e = { error: { code: "resume_not_found", type: "invalid_request_error", message: "no paused reply with this resume_id" } };
    return new Response(`data: ${JSON.stringify(e)}\n\n`, { headers: SSE });
  }
  return new Response(new ReadableStream({ start: (c) => go(c, req.signal, Number(body.pause_after ?? 0)) }), { headers: SSE });
}

/** The messages it remembers, by whose they are and the name up to them. */
const remembered = new Map<string, { message: Msg; before: string | null }>();
/** By the ids that requests came with: the names of what it remembers of them. */
const kept = new Map<string, Set<string>>();
const forgotten: string[] = [];
/** Aborts when the conversation is forgotten: its requests end, and new ones are refused. */
const gone = new Map<string, AbortController>();
const goneOf = (keep: string) => gone.get(keep) ?? (gone.set(keep, new AbortController()), gone.get(keep)!);
const DELETED = { code: "conversation_deleted", type: "invalid_request_error", message: "this conversation was deleted", param: null };
const KEEP = /^[0-9a-f]{32}$/;

/** Puts the earlier messages in front of a request's, and says what the whole is called. Null: they aren't here. */
function wholeOf(body: Record<string, unknown>, bytes: Buffer): string | undefined | null {
  const t = body.thread as { scope?: string; base?: string } | undefined;
  if (!t || body.resume_id !== undefined || !canRemember) return undefined;
  const keyOf = (name: string) => `${t.scope} ${name}`;
  const earlier: Msg[] = [];
  if (t.base && !remembered.has(keyOf(t.base))) return null;
  const mine = kept.get((body.keep as { id?: string } | undefined)?.id ?? "");
  for (let at: string | null = t.base ?? null; at; at = remembered.get(keyOf(at))!.before) {
    earlier.unshift(remembered.get(keyOf(at))!.message);
    mine?.add(keyOf(at));
  }
  let name: Buffer = t.base ? Buffer.from(t.base, "hex") : START;
  const raw = elementsOf(bytes, "messages") ?? [];
  ((body.messages as Msg[] | undefined) ?? []).forEach((message, i) => {
    const before = name.equals(START) ? null : name.toString("hex");
    name = next(name, raw[i]!);
    remembered.set(keyOf(name.toString("hex")), { message, before });
    mine?.add(keyOf(name.toString("hex")));
  });
  body.messages = [...earlier, ...((body.messages as Msg[] | undefined) ?? [])];
  return name.toString("hex");
}

function chat(req: Request, body: Record<string, unknown>): Response {
  const messages = (body.messages as Msg[] | undefined) ?? [];
  if (!Array.isArray(messages) || messages.length === 0) return error(400, "invalid_request", "messages is required");
  if (body.model !== MODEL_ID) return error(404, "model_not_found", `unknown model ${String(body.model)}`);
  const level = mapEffort(body.reasoning_effort);
  const { text, images } = lastUserText(messages);
  if (text.includes("[mock-error]")) return error(502, "engine_error", "mock engine failure", "api_error");

  let sample: Sample;
  let thinking: string;
  let answer: string;
  let plan: ToolPlan | null = null;
  const long = isTitleRequest(text) ? null : longReply(text);
  if (isTitleRequest(text)) {
    sample = { key: "title", about: "", titles: [], think: [], answer: titleFor(text), behaviour: "instant", rotate: false };
    thinking = "";
    answer = sample.answer;
  } else if (long) {
    sample = { key: "/big", about: "", titles: [], think: [], answer: "", rotate: false };
    ({ thinking, answer } = long);
  } else if (Array.isArray(body.tools) && (plan = toolPlan(messages, text) ?? filePlan(messages, text) ?? anyPlan(messages, text) ?? answered(messages, text))) {
    sample = { key: "/search", about: "", titles: [], think: [], answer: "", rotate: false };
    thinking = level === "none" ? "" : "calls" in plan
      ? plan.calls[0]!.name !== "web_search" && plan.calls[0]!.name !== "open_page"
        ? plan.calls[0]!.name.startsWith("ask_") ? "That depends on something only they know, so I'll ask." : plan.calls[0]!.name === "run_python" ? "Better to calculate this than to guess." : "This is something to keep, so it goes into a file."
        : `The user wants current information. I should use ${plan.calls[0]!.name === "web_search" ? "web_search to look it up" : "open_page to read the first result"}.`
      : !toolPlan(messages, text) ? "That's done." : "I have the tool results. Next:\n\n- **summarise** them\n- cite the links\n\nKeep it short.";
    answer = "answer" in plan ? plan.answer : (plan.say ?? "");
  } else {
    const picked = keywordSample(text);
    sample =
      picked === "help"
        ? { key: "/help", about: "", titles: [], think: ["List the keywords."], answer: HELP, rotate: false }
        : (picked ?? rotation[turn++ % rotation.length]!);
    thinking = sample.behaviour === "instant" ? "" : thinkingFor(sample, level, text, images);
    answer = (images ? `_(${images} image(s) received.)_\n\n` : "") + sample.answer;
  }
  const behaviour = sample.behaviour;
  if (behaviour === "turns" && notYet(prefixKey(messages), 4000)) return FULL();
  if (behaviour === "empty" || behaviour === "truncated") answer = "";
  const calls = plan && "calls" in plan ? plan.calls.map((c, k) => ({ id: `call_${crypto.randomUUID().slice(0, 8)}${k}`, ...c })) : [];
  const finishReason = calls.length ? "tool_calls" : behaviour === "truncated" ? "length" : "stop";

  const id = `chatcmpl-${crypto.randomUUID().slice(0, 12)}`;
  const created = Math.floor(Date.now() / 1000);
  const includeUsage = (body.stream_options as { include_usage?: boolean } | undefined)?.include_usage === true;
  const promptTokens = messages.reduce((n, m) => n + messageTokens(m), 0);
  const cached = Math.min(promptTokens, cachedTokens(messages));
  const promptN = promptTokens - cached;
  const added = messages.slice(messages.findLastIndex((m) => m.role === "assistant") + 1).filter((m) => m.role !== "system").reduce((n, m) => n + messageTokens(m), 0);
  const truncatedField = behaviour === "truncated" ? { truncated_in_thinking: true } : {};

  if (body.stream !== true) {
    if (behaviour === "error") return error(502, "engine_error", "mock engine failure", "api_error");
    const n = tokens(thinking).length + tokens(answer).length;
    return Response.json({
      id, object: "chat.completion", created, model: MODEL_ID, system_fingerprint: "fp_mock000000000000",
      choices: [{ index: 0, message: { role: "assistant", content: calls.length ? null : answer, ...(thinking ? { reasoning_content: thinking } : {}), ...(calls.length ? { tool_calls: calls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } })) } : {}) }, finish_reason: finishReason, ...truncatedField }],
      usage: { prompt_tokens: promptTokens, completion_tokens: n, total_tokens: promptTokens + n, prompt_tokens_details: { cached_tokens: cached, new_tokens: added } },
      reasoning_effort: level,
      timings: { queue_ms: 0, prompt_n: promptN, prompt_ms: round1(promptN / PROMPT_TOKENS_PER_S * 1000), predicted_n: n, predicted_ms: round1(n / tokensPerS * 1000) },
    });
  }

  const enc = new TextEncoder();
  const line = (obj: unknown) => enc.encode(`data: ${JSON.stringify(obj)}\n\n`);
  const chunk = (delta: Record<string, unknown>, finish: string | null = null, extra: Record<string, unknown> = {}, choiceExtra: Record<string, unknown> = {}) =>
    line({ id, object: "chat.completion.chunk", created, model: MODEL_ID, system_fingerprint: "fp_mock000000000000", choices: [{ index: 0, delta, finish_reason: finish, ...choiceExtra }], ...extra });

  let tps = tokensPerS; // "/slow" thinks at the normal pace, then answers slowly
  const stream = new ReadableStream({
    async start(controller) {
      let n = 0;
      const dieAfter = isTitleRequest(text) ? -1 : state.dieAfter;
      if (dieAfter >= 0) state.dieAfter = -1;
      let signal = AbortSignal.any([req.signal, engine.run.signal]);
      const keep = (body.keep as { id: string } | undefined)?.id;
      const deleted = keep ? goneOf(keep).signal : null;
      const own = (asked: number) => (behaviour === "turns" ? Math.min(asked, 90) : asked);
      let pauseAfter = state.pause ? own(Number(body.pause_after ?? 0)) : 0;
      let part = { n: 0, start: 0, first: true }; // where this response began
      let writing = false;
      const count = (on: boolean) => {
        if (on === writing) return;
        writing = on;
        state.writing += on ? 1 : -1;
        state.most = Math.max(state.most, state.writing);
      };
      const usage = (end: number) => line({
        id, object: "chat.completion.chunk", created, model: MODEL_ID, choices: [],
        usage: { prompt_tokens: promptTokens + part.n, completion_tokens: n - part.n, total_tokens: promptTokens + n, prompt_tokens_details: { cached_tokens: part.first ? cached : promptTokens + part.n, new_tokens: added } },
        timings: {
          queue_ms: 0, prompt_n: part.first ? promptN : 0, prompt_ms: part.first ? promptMs : 1, predicted_n: n - part.n, predicted_ms: round1(end - part.start),
        },
        ...(part.first ? { reasoning_effort: level } : {}),
      });
      let promptMs = 0;
      /** Before each token: pause here when this response has its tokens. False: the client is gone. */
      const mayWrite = async () => {
        if (engine.run.signal.aborted || (dieAfter >= 0 && n >= dieAfter)) {
          // What was written arrives first: a connection that is reset at the same moment can take it along.
          if (n > part.n) await sleep(100);
          throw controller.error(new Error("the node died"));
        }
        if (deleted?.aborted) {
          controller.enqueue(line({ error: DELETED }));
          controller.close();
          return false;
        }
        if (signal.aborted) return false;
        if (!pauseAfter || n - part.n < pauseAfter) return true;
        const rid = `rsm_${crypto.randomUUID().replaceAll("-", "")}`;
        if (behaviour === "turns") later.set(rid, Date.now() + 4000);
        controller.enqueue(chunk({}, "paused", {}, { resume_id: rid }));
        if (includeUsage) controller.enqueue(usage(performance.now()));
        controller.enqueue(enc.encode("data: [DONE]\n\n"));
        controller.close();
        count(false);
        deleted?.addEventListener("abort", () => paused.delete(rid), { once: true });
        await new Promise<void>((go) => paused.set(rid, (c, s, p) => {
          [controller, signal, pauseAfter] = [c as typeof controller, AbortSignal.any([s, engine.run.signal]), own(p)];
          go();
        }));
        count(true);
        controller.enqueue(chunk({ role: "assistant", content: "" }));
        if (realistic) await sleep(100);
        part = { n, start: performance.now(), first: false };
        due = part.start;
        return true;
      };
      count(true);
      // Pace: ~tps with ±30% jitter per token and a short hiccup now and then. Sleeps are batched so
      // high test speeds don't pay a timer per token.
      let due = performance.now();
      const pace = async () => {
        due += (1000 / Math.max(1, tps)) * (0.7 + Math.random() * 0.6);
        if (realistic && behaviour !== "instant" && Math.random() < 1 / 60) due += 80 + Math.random() * 220;
        const wait = due - performance.now();
        if (wait > 4) await sleep(wait);
      };
      let rush = long ? Math.max(0, thinking.length + answer.length - long.live) : 0; // characters that arrive at once
      const emit = async (field: "reasoning_content" | "content", whole: string) => {
        let s = whole;
        while (rush > 0 && s && !signal.aborted) {
          const part = s.slice(0, Math.min(rush, 4000));
          controller.enqueue(chunk({ [field]: part }));
          rush -= part.length;
          s = s.slice(part.length);
          await sleep(0);
          due = performance.now();
        }
        for (const t of tokens(s)) {
          if (!(await mayWrite())) return false;
          controller.enqueue(chunk({ [field]: t }));
          n++;
          if (behaviour !== "instant") await pace();
        }
        return !signal.aborted;
      };
      try {
        controller.enqueue(chunk({ role: "assistant", content: "" }, null, { reasoning_effort: level }));
        if (includeUsage) controller.enqueue(line({ choices: [], prompt: { tokens: promptTokens, cached_tokens: cached, disk_tokens: Math.floor(cached / 4), new_tokens: added } }));
        controller.enqueue(enc.encode(": keep-alive\n\n"));
        // Setup before the engine starts (not in prompt_ms), then reading the uncached prompt tokens at
        // ~1,500 tok/s (prompt_ms).
        let promptStart = performance.now();
        if (realistic && behaviour !== "instant") {
          await sleep(60 + Math.random() * 120);
          promptStart = performance.now();
          await sleep(Math.min(8000, 15 + Math.random() * 10 + (promptN / PROMPT_TOKENS_PER_S) * 1000));
        }
        due = part.start = performance.now();
        promptMs = round1(realistic ? part.start - promptStart : (promptN / PROMPT_TOKENS_PER_S) * 1000 + 15);
        if (!(await emit("reasoning_content", thinking))) return;
        if (behaviour === "slow") tps = slowTokensPerS;

        if (behaviour === "stall") {
          const cut = answer.indexOf("…and we're back");
          if (!(await emit("content", answer.slice(0, cut)))) return;
          const until = Date.now() + stallS * 1000;
          while (Date.now() < until) {
            if (signal.aborted) return;
            await sleep(Math.min(5000, until - Date.now()));
            controller.enqueue(enc.encode(": keep-alive\n\n")); // what the node sends while idle
          }
          due = performance.now();
          if (!(await emit("content", answer.slice(cut)))) return;
        } else if (!(await emit("content", answer))) return;

        // Tool calls: the id and name first, then the arguments in a few pieces (OpenAI's stream form).
        for (const [k, c] of calls.entries()) {
          if (signal.aborted) return;
          controller.enqueue(chunk({ tool_calls: [{ index: k, id: c.id, type: "function", function: { name: c.name, arguments: "" } }] }));
          const argText = JSON.stringify(c.args);
          for (let at = 0; at < argText.length; at += 12) {
            if (!(await mayWrite())) return;
            controller.enqueue(chunk({ tool_calls: [{ index: k, function: { arguments: argText.slice(at, at + 12) } }] }));
            n++;
            await pace();
          }
        }

        if (behaviour === "error") {
          controller.enqueue(line({ error: { code: "engine_error", type: "api_error", message: "mock engine failure mid-stream", param: null, request_id: `req_${crypto.randomUUID().slice(0, 12)}` } }));
          controller.close();
          return;
        }
        const end = Math.max(performance.now(), due);
        controller.enqueue(chunk({}, finishReason, {}, truncatedField));
        rememberPrefixes(messages, answer);
        if (includeUsage) {
          controller.enqueue(usage(end));
        }
        controller.enqueue(enc.encode("data: [DONE]\n\n"));
        controller.close();
      } catch {
        // Client went away: stop writing (the node cancels the engine request).
      } finally {
        count(false);
      }
    },
  });
  return new Response(stream, { headers: { ...SSE, "X-Reasoning-Effort": level } });
}

const server = Bun.serve({
  hostname: host,
  port,
  idleTimeout: 0,
  async fetch(req) {
    const url = new URL(req.url);
    if (state.hang && url.pathname !== "/mock") return new Promise<Response>(() => {});
    if (url.pathname === "/healthz") return Response.json({ status: "up" });
    if (!state.allow && url.pathname !== "/mock") return error(403, "source_not_allowed", "this address may not use the node", "permission_error");
    const role = keyOf(req);
    if (!role) return error(401, "unauthorized", "missing or wrong key", "authentication_error");
    if (req.method === "GET" && url.pathname === "/v1/models") return Response.json({ object: "list", data: proxyOnly ? [] : process.env.MOCK_MODEL ? [modelInfo()] : [modelInfo(), SMALL] });
    if (req.method === "GET" && url.pathname === "/v1/node/info") {
      return Response.json({
        object: "node.info", name, version: "0.0.0-mock", api_version: "v1", started_at: engine.started, uptime_s: 1, adapter: proxyOnly ? "none" : "strata",
        engine: { ...engine.status().engine, state: engine.state }, capabilities: { chat: !proxyOnly, web_fetch: webKey !== "", threads: canRemember, ...(canForget ? { forget: engine.wasReady } : {}), ...(tellsLive ? { live: true } : {}) }, threads: { ttl_s: 600, max_bytes: 256 << 20 }, ...(canRemember ? { request_encodings: ["gzip"] } : {}), web: { enabled: webKey !== "", methods: ["GET", "POST"] },
      });
    }
    if (req.method === "GET" && url.pathname === "/v1/node/load") return Response.json(engine.load_({ read: PROMPT_TOKENS_PER_S, write: tokensPerS }));
    if (req.method === "GET" && url.pathname === "/v1/node/stats") return Response.json(engine.stats());
    if (req.method === "GET" && url.pathname === "/v1/node/live" && tellsLive) return engine.live();
    if (url.pathname.startsWith("/v1/admin/")) {
      if (role !== "admin") return error(403, "forbidden", "this needs an admin key", "permission_error");
      return (await engine.admin(req, url, (s, c, t, more) => error(s, c, t, "invalid_request_error", more))) ?? error(404, "not_found", "not found");
    }
    if (req.method === "POST" && url.pathname === "/v1/web/fetch") {
      if (role !== "web") return error(403, "forbidden", "this key does not have the web permission", "permission_error");
      const asked = (await req.json()) as { url?: string };
      if (!asked.url) return error(400, "invalid_request", "url is required");
      state.web++;
      const page = `<html><head><title>From ${name}</title></head><body><article><p>${`This page came through ${name}. `.repeat(8)}</p></article></body></html>`;
      return Response.json({ object: "web.fetch", status: 200, url: asked.url, content_type: "text/html", body_base64: Buffer.from(page).toString("base64"), bytes: page.length, truncated: false, redirects: 0, ms: 1 });
    }
    if (req.method === "GET" && url.pathname === `/v1/models/${MODEL_ID}`) return Response.json(modelInfo());
    if (req.method === "POST" && url.pathname === "/v1/chat/completions") {
      let body: Record<string, unknown>;
      let bytes: Buffer;
      try {
        const sent = Buffer.from(await req.arrayBuffer());
        bytes = req.headers.get("content-encoding") === "gzip" ? Buffer.from(Bun.gunzipSync(sent)) : sent;
        body = JSON.parse(bytes.toString("utf8")) as Record<string, unknown>;
        if (body.resume_id === undefined) [state.bytes, state.messages] = [sent.length, (body.messages as unknown[] | undefined)?.length ?? 0];
      } catch {
        return error(400, "invalid_json", "body is not JSON");
      }
      if (engine.state !== "ready") return error(proxyOnly ? 404 : 503, proxyOnly ? "no_engine" : "engine_unavailable", `the engine is ${engine.state}`, "api_error");
      if (state.refuse) {
        const code = state.refuse;
        state.refuse = "";
        return error(code.startsWith("context") || code.startsWith("invalid") ? 400 : 502, code, `mock: ${code}`, "api_error");
      }
      if (!canForget) delete body.keep;
      const keep = body.keep as { id?: unknown } | undefined;
      if (keep !== undefined) {
        if (typeof keep?.id !== "string" || !KEEP.test(keep.id)) return error(400, "invalid_request", "keep isn't right");
        if (goneOf(keep.id).signal.aborted) return error(410, DELETED.code, DELETED.message);
        if (!kept.has(keep.id)) kept.set(keep.id, new Set());
      }
      const name = wholeOf(body, bytes);
      if (name === null) {
        state.unknown++;
        return error(409, "thread_unknown", "this conversation is not remembered (any more): send all of its messages");
      }
      const named = (r: Response) => (name && r.headers.set("X-Thread", name), r);
      if (!isTitleRequest(JSON.stringify(body))) state.chats++;
      if (state.busy > 0) {
        state.busy--;
        return named(FULL());
      }
      return named(body.resume_id !== undefined ? resume(req, body) : chat(req, body));
    }
    const freed = /^\/v1\/chat\/completions\/(\w+)$/.exec(url.pathname);
    if (req.method === "DELETE" && freed) {
      return paused.delete(freed[1]!) ? new Response(null, { status: 204 }) : error(404, "resume_not_found", "no paused reply with this resume_id");
    }
    const forget = /^\/v1\/conversations\/([^/]+)$/.exec(url.pathname);
    if (req.method === "DELETE" && forget && canForget) {
      if (!KEEP.test(forget[1]!)) return error(400, "invalid_request", "not an id");
      goneOf(forget[1]!).abort();
      const names = kept.get(forget[1]!) ?? [];
      kept.delete(forget[1]!);
      // What others begin with too stays.
      for (const name of names) if (![...kept.values()].some((k) => k.has(name))) remembered.delete(name);
      if (engine.state !== "ready") return error(503, "engine_unavailable", `the engine is ${engine.state}`, "api_error");
      const [code, only] = state.refuseForget ?? [];
      if (code && (!only || only === forget[1])) return error(code === "forget_unsupported" ? 501 : 503, code, `mock: ${code}`, "api_error");
      forgotten.push(forget[1]!);
      return new Response(null, { status: 204 });
    }
    if (url.pathname === "/mock") {
      if (req.method === "POST") {
        const o = (await req.json()) as { forget?: boolean; busy?: number; pause?: boolean; allow?: boolean; hang?: boolean; dieAfter?: number; refuse?: string; trip?: boolean; forgetThreads?: boolean; refuseForget?: typeof state.refuseForget; restart?: boolean };
        if (o.forgetThreads) remembered.clear();
        if (o.forget) paused.clear();
        if (o.refuseForget !== undefined) state.refuseForget = o.refuseForget;
        if (o.busy !== undefined) state.busy = o.busy;
        if (o.pause !== undefined) state.pause = o.pause;
        if (o.allow !== undefined) state.allow = o.allow;
        if (o.hang !== undefined) state.hang = o.hang;
        if (o.dieAfter !== undefined) state.dieAfter = o.dieAfter;
        if (o.refuse !== undefined) state.refuse = o.refuse;
        if (o.trip) engine.trip();
        if (o.restart) {
          for (const known of [remembered, kept, gone]) known.clear();
          engine.restart();
        }
        state.most = state.writing;
      }
      return Response.json({ ...state, paused: paused.size, remembered: remembered.size, kept: [...kept.keys()], forgotten });
    }
    return error(404, "not_found", "not found");
  },
});

console.log(`mock-node listening on http://${server.hostname}:${server.port}`);
