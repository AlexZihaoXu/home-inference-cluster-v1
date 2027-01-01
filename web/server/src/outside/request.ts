// A program's chat request, checked and put together anew for the node: only what is named here gets there, whatever else
// was sent (docs/api.md lists it). So the queue's own fields (pause_after, resume_id) can't come from outside, and what is
// wrong is said at once instead of after a wait for a turn.
//
// Fields that wouldn't change what the answer may be are ignored, like OpenAI's servers and the node do with many: store,
// user, metadata, penalties, … Those that ask for something that can't be given are refused: several choices, logprobs, audio.

import type { NodeModelInfo } from "../llm.ts";
import type { Size } from "../nodes/threads.ts";
import { ApiError, bad } from "./errors.ts";

type Json = Record<string, unknown>;

const MAX_MESSAGES = 5000;
const MAX_TOOLS = 512;
const EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
const ROLES = ["system", "developer", "user", "assistant", "tool"];
const IMAGE = /^data:image\/[a-z.+-]{1,20};base64,/i;

const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
/** Clients send null for "not set". */
const absent = (v: unknown): v is null | undefined => v === undefined || v === null;

export interface Asked {
  model: string;
  stream: boolean;
  /** Usage at the end of a stream; without streaming it's always there. */
  usage: boolean;
  /** The conversation is to be remembered (docs/api.md, "Sending only what's new"). `base`: the messages go on from this one. */
  thread: { base: Buffer | null } | null;
}

/** What can be known without knowing the model. */
export function readAsked(b: Json): Asked {
  if (typeof b.model !== "string" || !b.model) throw bad("model", "Name a model, or \"default\". GET /v1/models lists them.", "missing_required_parameter");
  if (!absent(b.stream) && typeof b.stream !== "boolean") throw bad("stream", "stream must be true or false.");
  if (!absent(b.stream_options) && !isObject(b.stream_options)) throw bad("stream_options", "stream_options must be an object.");
  return { model: b.model, stream: b.stream === true, usage: (b.stream_options as Json | null | undefined)?.include_usage === true, thread: threadOf(b.thread) };
}

function threadOf(t: unknown): Asked["thread"] {
  if (absent(t)) return null;
  if (!isObject(t)) throw bad("thread", "thread must be an object.");
  if (absent(t.base)) return { base: null };
  if (typeof t.base !== "string" || !/^[0-9a-f]{64}$/.test(t.base)) throw bad("thread.base", "thread.base must be 64 lower-case hex digits, as X-Thread has them.");
  return { base: Buffer.from(t.base, "hex") };
}

/** `longest`: the tokens an answer may have when the request doesn't say. `before`: what the messages go on from. */
export function bodyForNode(b: Json, model: NodeModelInfo, longest: number, before: Size | null = null): Json & { messages: Json[] } {
  refuseOthers(b);
  if (before?.images && model.capabilities?.images !== true) throw bad("thread.base", "This model doesn't take images, and the conversation has some.", "images_not_supported");
  const out: Json & { messages: Json[] } = { model: model.id, messages: messagesOf(b.messages, model, before?.messages ?? 0) };
  const number = (name: string, fits: (n: number) => boolean, range: string, whole = false) => {
    const v = b[name];
    if (absent(v)) return;
    if (typeof v !== "number" || (whole && !Number.isSafeInteger(v)) || !fits(v)) throw bad(name, `${name} must be ${range}.`);
    out[name] = v;
  };
  number("temperature", (n) => n >= 0 && n <= 2, "a number from 0 to 2");
  number("top_p", (n) => n > 0 && n <= 1, "a number above 0, up to 1");
  number("min_p", (n) => n >= 0 && n <= 1, "a number from 0 to 1");
  number("top_k", (n) => n >= 0 && n <= 1000, "a whole number from 0 to 1000", true);
  number("seed", (n) => n >= 0, "a whole number, 0 or more", true);

  // Both are the same here: thinking and answer together. OpenAI's newer name goes first.
  const name = absent(b.max_completion_tokens) ? "max_tokens" : "max_completion_tokens";
  number(name, (n) => n >= 1 && n <= model.max_context, `a whole number from 1 to ${model.max_context}, the model's context`, true);
  out.max_completion_tokens = out[name] ?? Math.min(longest, model.max_context);
  delete out.max_tokens;

  if (!absent(b.stop)) {
    const list = Array.isArray(b.stop) ? b.stop : [b.stop];
    if (list.length > 4 || !list.every((s) => typeof s === "string" && s !== "" && Buffer.byteLength(s) <= 256)) throw bad("stop", "stop must be one text or up to 4, each of 1 to 256 bytes.");
    if (list.length) out.stop = list;
  }
  if (!absent(b.response_format)) {
    const f = b.response_format;
    if (!isObject(f) || typeof f.type !== "string") throw bad("response_format", "response_format must be an object with a type.");
    if (f.type !== "text") out.response_format = f.json_schema === undefined ? { type: f.type } : { type: f.type, json_schema: f.json_schema };
  }
  toolsOf(b, model, out);
  effortOf(b, out);
  return out;
}

function refuseOthers(b: Json) {
  const not = (name: string, message: string) => bad(name, message, "unsupported_parameter");
  if (!absent(b.n) && b.n !== 1) throw not("n", "Only one answer at a time: n must be 1.");
  if (b.logprobs === true || (typeof b.top_logprobs === "number" && b.top_logprobs > 0)) throw not("logprobs", "logprobs aren't available.");
  if (!absent(b.audio) || (Array.isArray(b.modalities) && b.modalities.some((m) => m !== "text"))) throw not("modalities", "Answers are text only.");
  if (!absent(b.functions) || !absent(b.function_call)) throw not("functions", "functions and function_call are the old form: use tools and tool_choice.");
  if (!absent(b.web_search_options)) throw not("web_search_options", "There is no web search here. Bring your own with tools.");
}

function messagesOf(raw: unknown, model: NodeModelInfo, before: number): Json[] {
  if (before && (absent(raw) || (Array.isArray(raw) && raw.length === 0))) return []; // the same once more
  if (!Array.isArray(raw) || raw.length === 0) throw bad("messages", "messages must be a list with at least one message.", absent(raw) ? "missing_required_parameter" : undefined);
  if (before + raw.length > MAX_MESSAGES) throw bad("messages", `At most ${MAX_MESSAGES} messages fit in a request.`, "too_many_messages");
  return raw.map((m: unknown, i) => {
    const at = `messages[${i}]`;
    if (!isObject(m)) throw bad(at, "Each message must be an object.");
    const role = m.role;
    if (typeof role !== "string" || !ROLES.includes(role)) throw bad(`${at}.role`, `role must be one of ${ROLES.join(", ")}.`);
    const out: Json = { role, content: contentOf(m.content, role, at, model) };
    if (role === "assistant") {
      if (typeof m.reasoning_content === "string" && m.reasoning_content) out.reasoning_content = m.reasoning_content;
      if (!absent(m.tool_calls)) {
        if (!Array.isArray(m.tool_calls)) throw bad(`${at}.tool_calls`, "tool_calls must be a list.");
        const calls = m.tool_calls.map((c: unknown, j) => {
          const f = isObject(c) && isObject(c.function) ? c.function : null;
          if (!f || typeof (c as Json).id !== "string" || typeof f.name !== "string" || typeof f.arguments !== "string") {
            throw bad(`${at}.tool_calls[${j}]`, "Each tool call needs an id and a function with a name and arguments, all of them text.");
          }
          return { id: (c as Json).id, type: "function", function: { name: f.name, arguments: f.arguments } };
        });
        if (calls.length) out.tool_calls = calls;
      }
    }
    if (role === "tool") {
      if (typeof m.tool_call_id !== "string") throw bad(`${at}.tool_call_id`, "A tool message needs the tool_call_id it answers.", "missing_required_parameter");
      out.tool_call_id = m.tool_call_id;
    }
    if (out.content === null && role !== "assistant") throw bad(`${at}.content`, "content must be a text or a list of parts.");
    return out;
  });
}

function contentOf(raw: unknown, role: string, at: string, model: NodeModelInfo): string | Json[] | null {
  if (typeof raw === "string") return raw;
  if (absent(raw)) return null;
  if (!Array.isArray(raw)) throw bad(`${at}.content`, "content must be a text or a list of parts.");
  return raw.map((p: unknown, j) => {
    const here = `${at}.content[${j}]`;
    if (!isObject(p)) throw bad(here, "Each part must be an object.");
    if ((p.type === "text" || p.type === "input_text") && typeof p.text === "string") return { type: "text", text: p.text };
    if (p.type !== "image_url") throw bad(here, "Only text and image_url parts can be used.", "unsupported_content");
    if (role !== "user") throw bad(here, "Images can only be in user messages.", "image_role_not_allowed");
    if (model.capabilities?.images !== true) throw bad(here, "This model doesn't take images.", "images_not_supported");
    const url = isObject(p.image_url) ? p.image_url.url : p.image_url;
    if (typeof url !== "string") throw bad(here, "image_url needs a url.", "invalid_image");
    if (!IMAGE.test(url)) throw bad(here, "Send the image itself, as data:image/png;base64,… or jpeg, gif or bmp. Links aren't opened.", url.startsWith("data:") ? "invalid_image" : "remote_image_not_allowed");
    return { type: "image_url", image_url: { url } };
  });
}

function toolsOf(b: Json, model: NodeModelInfo, out: Json) {
  const names = new Set<string>();
  if (!absent(b.tools)) {
    if (!Array.isArray(b.tools)) throw bad("tools", "tools must be a list.");
    if (b.tools.length > MAX_TOOLS) throw bad("tools", `At most ${MAX_TOOLS} tools fit in a request.`);
    const tools = b.tools.map((t: unknown, i) => {
      const f = isObject(t) && t.type === "function" && isObject(t.function) ? t.function : null;
      if (!f) throw bad(`tools[${i}]`, "Only tools of the type function can be used.");
      if (typeof f.name !== "string" || !f.name) throw bad(`tools[${i}].function.name`, "Each function needs a name.");
      if (!absent(f.description) && typeof f.description !== "string") throw bad(`tools[${i}].function.description`, "description must be a text.");
      if (!absent(f.parameters) && !isObject(f.parameters)) throw bad(`tools[${i}].function.parameters`, "parameters must be a JSON Schema object.");
      names.add(f.name);
      return { type: "function", function: { name: f.name, ...(absent(f.description) ? {} : { description: f.description }), ...(absent(f.parameters) ? {} : { parameters: f.parameters }) } };
    });
    if (tools.length) {
      if (model.capabilities?.tools !== true) throw bad("tools", "This model doesn't take tools.", "unsupported_parameter");
      out.tools = tools;
    }
  }
  const c = b.tool_choice;
  if (absent(c)) return;
  const name = isObject(c) && c.type === "function" && isObject(c.function) ? c.function.name : undefined;
  if (c !== "none" && c !== "auto" && c !== "required" && typeof name !== "string") throw bad("tool_choice", "tool_choice must be none, auto, required or a function by its name.");
  if (!out.tools) {
    if (c === "none" || c === "auto") return;
    throw bad("tool_choice", "tool_choice needs tools.");
  }
  if (typeof name === "string" && !names.has(name)) throw bad("tool_choice", "tool_choice names a function that isn't among the tools.");
  out.tool_choice = typeof name === "string" ? { type: "function", function: { name } } : c;
}

/** Every spelling the node knows (docs/node-api.md, section 5), of which it takes the first. */
function effortOf(b: Json, out: Json) {
  const level = (v: unknown, name: string): string | undefined => {
    if (absent(v)) return undefined;
    if (typeof v !== "string" || !EFFORTS.includes(v)) throw bad(name, `${name} must be one of ${EFFORTS.join(", ")}.`);
    return v;
  };
  const flag = (v: unknown, name: string): boolean | undefined => {
    if (absent(v)) return undefined;
    if (typeof v !== "boolean") throw bad(name, `${name} must be true or false.`);
    return v;
  };
  const group = (name: string, fields: Json) => {
    const given = Object.entries(fields).filter(([, v]) => v !== undefined);
    if (given.length) out[name] = Object.fromEntries(given);
  };
  const part = (name: string): Json => {
    if (!absent(b[name]) && !isObject(b[name])) throw bad(name, `${name} must be an object.`);
    return (b[name] as Json | null | undefined) ?? {};
  };
  const top = level(b.reasoning_effort, "reasoning_effort");
  if (top !== undefined) out.reasoning_effort = top;
  const [r, k] = [part("reasoning"), part("chat_template_kwargs")];
  group("reasoning", { effort: level(r.effort, "reasoning.effort"), enabled: flag(r.enabled, "reasoning.enabled") });
  group("chat_template_kwargs", { reasoning_effort: level(k.reasoning_effort, "chat_template_kwargs.reasoning_effort"), enable_thinking: flag(k.enable_thinking, "chat_template_kwargs.enable_thinking") });
  const on = flag(b.enable_thinking, "enable_thinking");
  if (on !== undefined) out.enable_thinking = on;
}

export function parseBody(text: string): Json {
  try {
    const v: unknown = JSON.parse(text);
    if (isObject(v)) return v;
  } catch {
    // The parser's own words could repeat something of the request.
  }
  throw new ApiError(400, "invalid_json", "The body must be a JSON object.");
}
