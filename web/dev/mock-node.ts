// A tiny OpenAI-compatible stand-in for the compute node, for UI work without a GPU.
//
// It follows docs/node-api.md where the web server cares: bearer key, GET /healthz, GET /v1/models,
// POST /v1/chat/completions with SSE (reasoning_content, then content), reasoning_effort, stop on
// client disconnect, a usage chunk with stream_options.include_usage, and the error shape.
//
// Run: MOCK_NODE_KEY=... (or MOCK_NODE_KEY_FILE=path) bun web/dev/mock-node.ts [--host 127.0.0.1] [--port 8491]
// Speed: MOCK_TOKENS_PER_S (default 40), MOCK_THINK_WORDS (scales thinking length).

const args = new Map<string, string>();
for (let i = 2; i < Bun.argv.length; i += 2) args.set(Bun.argv[i]!.replace(/^--/, ""), Bun.argv[i + 1] ?? "");

const host = args.get("host") ?? process.env.MOCK_HOST ?? "127.0.0.1";
const port = Number(args.get("port") ?? process.env.MOCK_PORT ?? 8491);
const keyFile = process.env.MOCK_NODE_KEY_FILE;
const key = (keyFile ? await Bun.file(keyFile).text() : (process.env.MOCK_NODE_KEY ?? "")).trim();
const tokensPerS = Number(process.env.MOCK_TOKENS_PER_S ?? 40);
const thinkScale = Number(process.env.MOCK_THINK_WORDS ?? 1);

if (key.length < 16) {
  console.error("mock-node: set MOCK_NODE_KEY (at least 16 characters)");
  process.exit(2);
}

export const MODEL_ID = "mock-nemochonk_mxfp4";
const LEVELS = ["none", "low", "high", "xhigh"] as const;
type Level = (typeof LEVELS)[number];

function modelInfo() {
  return {
    id: MODEL_ID,
    object: "model",
    created: 1766300000,
    owned_by: "mock-node",
    status: "ready",
    max_context: 204800,
    slots: 2,
    capabilities: { thinking: true, tools: false, images: true },
    thinking: { levels: [...LEVELS], default: "low", can_disable: true },
    defaults: { max_tokens: 16384, reasoning_effort: "low", temperature: 1.0 },
    fingerprint: "fp_mock000000000000",
  };
}

function error(status: number, code: string, message: string, type = "invalid_request_error") {
  return Response.json(
    { error: { code, type, message, param: null, request_id: `req_${crypto.randomUUID().slice(0, 12)}` } },
    { status, headers: status === 401 ? { "WWW-Authenticate": "Bearer" } : {} },
  );
}

function authorized(req: Request): boolean {
  const h = req.headers.get("authorization") ?? "";
  const given = Buffer.from(h.startsWith("Bearer ") ? h.slice(7) : "");
  const want = Buffer.from(key);
  return given.length === want.length && crypto.timingSafeEqual(given, want);
}

function mapEffort(raw: unknown): Level {
  const v = typeof raw === "string" ? raw : "low";
  if (v === "max") return "xhigh";
  if (v === "minimal") return "low";
  if (v === "medium") return "high";
  return (LEVELS as readonly string[]).includes(v) ? (v as Level) : "low";
}

type Part = { type: string; text?: string };
type Msg = { role: string; content: string | Part[] | null };

function lastUserText(messages: Msg[]): { text: string; images: number } {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role !== "user") continue;
    if (typeof m.content === "string") return { text: m.content, images: 0 };
    const parts = m.content ?? [];
    return {
      text: parts.filter((p) => p.type === "text").map((p) => p.text ?? "").join(" "),
      images: parts.filter((p) => p.type === "image_url").length,
    };
  }
  return { text: "", images: 0 };
}

function thinkingFor(level: Level, text: string, images: number): string {
  if (level === "none") return "";
  const base = [
    `The user wrote: "${text.slice(0, 80)}${text.length > 80 ? "…" : ""}".`,
    images ? `There ${images === 1 ? "is one image" : `are ${images} images`} attached; I should mention it.` : "",
    "Let me think about how to structure a helpful answer.",
    "A short intro, then a table, then a code sample, then a list of next steps.",
    "I should keep the table small so it renders well on a phone.",
  ].filter(Boolean);
  const reps = Math.max(1, Math.round((level === "low" ? 1 : level === "high" ? 3 : 6) * thinkScale));
  const out: string[] = [];
  for (let r = 0; r < reps; r++) {
    out.push(...base.map((s) => (r === 0 ? s : `Checking again (${r + 1}): ${s}`)));
  }
  return out.join("\n\n");
}

function answerFor(text: string, level: Level, images: number): string {
  const lower = text.toLowerCase();
  if (lower.includes("title for this conversation") || lower.includes("short title")) {
    const words = text.replace(/[^\p{L}\p{N} ]/gu, " ").split(/\s+/).filter((w) => w.length > 3);
    return words.slice(-4).map((w) => w[0]!.toUpperCase() + w.slice(1)).join(" ") || "Mock Conversation";
  }
  if (lower.includes("short")) return `Short answer at effort **${level}**.`;
  return [
    `Here is a **mock** answer at effort \`${level}\`${images ? `, with ${images} image(s) received` : ""}.`,
    "",
    "| Family | Architecture | Notes |",
    "|---|---|---|",
    "| STM32F4 | ARM Cortex-M4 | common |",
    "| CH32V | RISC-V | cheap |",
    "| RP2350 | Cortex-M33 or Hazard3 | both |",
    "",
    "Some code:",
    "",
    "```ts",
    "function greet(name: string): string {",
    "  return `Hello, ${name}!`;",
    "}",
    "console.log(greet(\"world\"));",
    "```",
    "",
    "Next steps:",
    "",
    "1. Read the table.",
    "2. Try the code.",
    "3. Ask a follow-up with a [link](https://example.com) and `inline code`.",
    "",
    "Things to check:",
    "",
    "- list spacing",
    "- **bold** and *italic* text",
    "- a longer item that wraps onto a second line on a phone, to check the line height inside one item",
    "",
    "> A quote, to check block styling.",
  ].join("\n");
}

// Split into word-ish chunks so streaming looks like tokens.
function tokens(s: string): string[] {
  return s.match(/\s*\S+|\s+/g) ?? [];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function chat(req: Request, body: Record<string, unknown>): Response {
  const messages = (body.messages as Msg[] | undefined) ?? [];
  if (!Array.isArray(messages) || messages.length === 0) return error(400, "invalid_request", "messages is required");
  if (body.model !== MODEL_ID) return error(404, "model_not_found", `unknown model ${String(body.model)}`);
  const level = mapEffort(body.reasoning_effort);
  const { text, images } = lastUserText(messages);
  if (text.includes("[mock-error]")) return error(502, "engine_error", "mock engine failure", "api_error");
  const thinking = thinkingFor(level, text, images);
  const answer = answerFor(text, level, images);
  const id = `chatcmpl-${crypto.randomUUID().slice(0, 12)}`;
  const created = Math.floor(Date.now() / 1000);
  const includeUsage = (body.stream_options as { include_usage?: boolean } | undefined)?.include_usage === true;
  const delay = 1000 / Math.max(1, tokensPerS);
  const promptTokens = JSON.stringify(messages).length >> 2;

  if (body.stream !== true) {
    return Response.json({
      id, object: "chat.completion", created, model: MODEL_ID, system_fingerprint: "fp_mock000000000000",
      choices: [{ index: 0, message: { role: "assistant", content: answer, ...(thinking ? { reasoning_content: thinking } : {}) }, finish_reason: "stop" }],
      usage: { prompt_tokens: promptTokens, completion_tokens: tokens(thinking + answer).length, total_tokens: 0 },
      reasoning_effort: level,
    });
  }

  const enc = new TextEncoder();
  const chunk = (delta: Record<string, unknown>, finish: string | null = null, extra: Record<string, unknown> = {}) =>
    enc.encode(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model: MODEL_ID, system_fingerprint: "fp_mock000000000000", choices: [{ index: 0, delta, finish_reason: finish }], ...extra })}\n\n`);

  const stream = new ReadableStream({
    async start(controller) {
      let n = 0;
      const signal = req.signal;
      try {
        controller.enqueue(chunk({ role: "assistant", content: "" }, null, { reasoning_effort: level }));
        controller.enqueue(enc.encode(": keep-alive\n\n"));
        await sleep(200);
        for (const t of tokens(thinking)) {
          if (signal.aborted) return;
          controller.enqueue(chunk({ reasoning_content: t }));
          n++;
          await sleep(delay);
        }
        for (const t of tokens(answer)) {
          if (signal.aborted) return;
          controller.enqueue(chunk({ content: t }));
          n++;
          await sleep(delay);
        }
        controller.enqueue(chunk({}, "stop"));
        if (includeUsage) {
          controller.enqueue(enc.encode(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model: MODEL_ID, choices: [], usage: { prompt_tokens: promptTokens, completion_tokens: n, total_tokens: promptTokens + n, prompt_tokens_details: { cached_tokens: 0 } }, reasoning_effort: level })}\n\n`));
        }
        controller.enqueue(enc.encode("data: [DONE]\n\n"));
        controller.close();
      } catch {
        // Client went away: stop writing (the node cancels the engine request).
      }
    },
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", "X-Reasoning-Effort": level } });
}

const server = Bun.serve({
  hostname: host,
  port,
  idleTimeout: 0,
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/healthz") return Response.json({ status: "up" });
    if (!authorized(req)) return error(401, "unauthorized", "missing or wrong key", "authentication_error");
    if (req.method === "GET" && url.pathname === "/v1/models") return Response.json({ object: "list", data: [modelInfo()] });
    if (req.method === "GET" && url.pathname === `/v1/models/${MODEL_ID}`) return Response.json(modelInfo());
    if (req.method === "POST" && url.pathname === "/v1/chat/completions") {
      let body: Record<string, unknown>;
      try {
        body = (await req.json()) as Record<string, unknown>;
      } catch {
        return error(400, "invalid_json", "body is not JSON");
      }
      return chat(req, body);
    }
    return error(404, "not_found", "not found");
  },
});

console.log(`mock-node listening on http://${server.hostname}:${server.port}`);
