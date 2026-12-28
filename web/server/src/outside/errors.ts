// What /v1 answers when something is wrong: OpenAI's error shape, so that their clients show the message and know whether to
// try again (they do for 429 and 5xx, after `Retry-After`).

import { NODE_LOADING, NODE_PAUSED } from "../nodes/pool.ts";
import { NOT_KNOWN, UNKNOWN } from "../nodes/threads.ts";

type Json = Record<string, unknown>;

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly param: string | null = null, readonly retryAfterS?: number) {
    super(message);
  }

  get body(): { error: { message: string; type: string; param: string | null; code: string } } {
    const type = this.status === 429 ? "rate_limit_error" : this.status >= 500 ? "server_error" : "invalid_request_error";
    return { error: { message: this.message, type, param: this.param, code: this.code } };
  }

  response(): Response {
    const headers: Record<string, string> = { "Cache-Control": "no-store" };
    if (this.status === 401) headers["WWW-Authenticate"] = "Bearer";
    if (this.retryAfterS !== undefined) headers["Retry-After"] = String(this.retryAfterS);
    return Response.json(this.body, { status: this.status, headers });
  }
}

export const bad = (param: string, message: string, code = "invalid_value") => new ApiError(400, code, message, param);

/** The request's own fault, as a node says it: its words help whoever sent it. */
const OWN_FAULT = /^(invalid_|images_|remote_image|unsupported_|image_role)/;

/**
 * Why a node, or the pool, wrote no answer or broke off. Only what a node says about the request itself is passed on; what it
 * says about its own trouble is for the admin (the request list has the code). `refused`: the pool's reason, for chats.
 */
export function fromNode(e: Json, refused: string | null = null): ApiError {
  const code = String(e.code ?? "");
  // The engine's own words about this speak of its command line.
  if (/response_format/.test(String(e.message ?? ""))) return new ApiError(400, "unsupported_parameter", "This model can't be held to a JSON format. Ask for JSON in the prompt, or give it a tool with the fields you need.", "response_format");
  // In the words of OpenAI's own error: coding agents know a chat that has become too long by them, and then summarize it and go on.
  if (code === "context_length_exceeded") return new ApiError(400, code, "Your input exceeds the context window of this model. Shorten it, or begin a new conversation.");
  if (OWN_FAULT.test(code)) return new ApiError(400, code, String(e.message ?? "The request is not valid."), typeof e.param === "string" ? e.param : null);
  switch (code) {
    case UNKNOWN:
      return threadUnknown();
    case "payload_too_large":
      return new ApiError(413, code, "The request is too large for the model's node.");
    case "model_not_found":
      return new ApiError(404, code, "This model isn't offered any more.", "model");
    case "queue_full":
    case "queue_timeout":
      return new ApiError(429, "busy", "The model is busy. Try again in a moment.", null, 15);
    case "no_node":
    case "no_answer":
    case "engine_unavailable":
      if (refused === NODE_LOADING) return new ApiError(503, "model_loading", "The model is being loaded. Try again in a minute or two.", null, 30);
      return new ApiError(503, "model_unavailable", refused === NODE_PAUSED ? "The model is paused right now. Try again later." : "The model is offline right now. Try again later.", null, 30);
    case "timeout":
      return new ApiError(504, code, "The answer took longer than the node allows.");
    case "cut_off":
      return cutOff();
    default:
      return new ApiError(502, "engine_error", "The model's engine reported an error.");
  }
}

/** The program has to send the whole conversation. */
export const threadUnknown = () => new ApiError(409, UNKNOWN, NOT_KNOWN.message, NOT_KNOWN.param);

/** Programs try again by themselves after these words and this status; pi with our package waits until we're back (docs/remote-sessions.md). */
export const restarting = () => new ApiError(503, "server_restarting", "The server is restarting. Please retry your request in a few seconds.", null, 5);

export const cutOff = () => new ApiError(502, "cut_off", "The answer broke off: its node stopped or was restarted.");
