# Node API (v1)

The compute node runs one inference engine on a GPU machine and serves this HTTP API. The web UI (on another
machine) calls the node; the node itself never calls out. Optionally, a node can also act as a **web proxy** for the
web UI's search and page tools (section 12): a separate fetcher service on the same machine makes those requests,
so the node and engine stay offline. A node can also be a web proxy only, with no engine. The machine-readable contract is
[`spec/node.openapi.yaml`](../spec/node.openapi.yaml); this page explains it. What the engine itself has to be able to do:
[engine-requirements.md](engine-requirements.md).

**In short**

- OpenAI-compatible chat (`POST /v1/chat/completions`), JSON or streaming (SSE).
- Two bearer keys per node: an inference key and an admin key.
- Node model IDs are short machine names (`nemochonk-nano-95b-a7b_mxfp4`). The web UI maps them to display names.
- Thinking effort uses OpenAI's levels: `none` < `minimal` < `low` < `medium` < `high` < `xhigh`. Each model lists
  the levels it really supports; other levels map to the nearest one.
- Stats (CPU, RAM, GPU, temperatures, disk), engine control, settings with rollback, logs and an audit trail.
- Optional web proxy (`POST /v1/web/fetch`), off by default, for keys with the `web` permission.

## Contents

1. [Keys and access](#1-keys-and-access)
2. [Common rules](#2-common-rules)
3. [Endpoints](#3-endpoints)
4. [Chat completions](#4-chat-completions)
5. [Thinking effort](#5-thinking-effort)
6. [Models](#6-models)
7. [Node info, load and stats](#7-node-info-load-and-stats)
8. [Admin](#8-admin)
9. [Watchdog](#9-watchdog)
10. [Configuration](#10-configuration)
11. [Notes for the web UI](#11-notes-for-the-web-ui)
12. [Web proxy](#12-web-proxy)

## 1. Keys and access

| Key | Prefix | Allows |
|---|---|---|
| inference | `nk_inf_` | chat, models, node info, load and stats |
| admin | `nk_adm_` | everything above, plus `/v1/admin/*` |

**Permissions.** A key can also list `"permissions": ["web"]` in the config: it may then use the web proxy
(`POST /v1/web/fetch`). No role implies it, admin included. `node keygen -role web` makes a key for this
(prefix `nk_web_`, role `inference`, permission `web`); `node hash-key ... -web` adds it to a key you chose.

- Send as `Authorization: Bearer <key>`.
- `node keygen` makes both keys: 32 random bytes, base64url, after the prefix. It prints each key once, and the
  config entries. The config file stores only SHA-256 hashes.
- A key you choose yourself: `node hash-key -role admin -name my-admin < keyfile` (at least 32 printable
  characters).
- Several keys per role are allowed (rotation: add the new one, switch the web UI, remove the old one).
- Keys are compared in constant time. Keys and prompt text are never logged.
- `GET /healthz` needs no key and says only `up` or `down`.
- `allowed_sources` (optional) limits client addresses (IPs or CIDRs) for every endpoint, `/healthz` included.

Status codes: no or wrong key → `401` with `WWW-Authenticate: Bearer`; a valid key with too little rights → `403`;
an address not in `allowed_sources` → `403 source_not_allowed`.

## 2. Common rules

- **Errors** always look like this, with the right HTTP status:

  ```json
  {"error": {"code": "queue_full", "type": "rate_limit_error", "message": "…", "param": null, "request_id": "req_…"}}
  ```

  `type` follows OpenAI's names so OpenAI clients show the message. `details` is added for settings validation.

  | Status | code | When |
  |---|---|---|
  | 400 | `invalid_json`, `invalid_request`, `context_length_exceeded`, `invalid_settings` | bad body or values; `param` names the field |
  | 400 | `images_not_supported`, `remote_image_not_allowed`, `unsupported_image_format`, `invalid_image`, `image_role_not_allowed` | image parts; see [Images](#images) |
  | 401 | `unauthorized` | missing or wrong key |
  | 403 | `forbidden`, `source_not_allowed` | inference key on admin, or no `web` permission; address not allowed |
  | 403 | `blocked` | web proxy: the URL, an address or the POST target is not allowed (section 12) |
  | 404 | `not_found`, `model_not_found`, `no_engine`, `web_disabled`, `resume_not_found` | `no_engine`: chat on a proxy-only node; `web_disabled`: the web proxy is off; `resume_not_found`: no such paused reply (section 4) |
  | 405 | `method_not_allowed` | |
  | 409 | `conflict`, `operation_in_progress`, `no_engine` | engine already running/stopped, another start/stop/restart is running, or no engine (proxy-only) |
  | 409 | `thread_unknown` | the conversation named in `thread.base` isn't remembered: send all of it ([Sending only what's new](#sending-only-whats-new)) |
  | 410 | `conversation_deleted` | the request's conversation (`keep`) was deleted, before it or while it ran |
  | 412 | `precondition_failed` | `If-Match` does not match the settings version |
  | 413 | `payload_too_large` | body over `limits.max_body_mib`, unpacked and with the remembered messages it goes on from |
  | 415 | `unsupported_media_type` | body is not `application/json`, or packed in another way than gzip |
  | 400 | `invalid_encoding` | the body isn't the gzip that `Content-Encoding` says |
  | 429 | `queue_full`, `web_busy` | all slots busy and the queue is full; too many web fetches at once; `Retry-After` |
  | 501 | `forget_unsupported` | the engine is too old to forget a conversation |
  | 502 | `engine_error`, `fetch_failed` | the engine failed; the web fetch failed (DNS, connect, TLS, redirects) |
  | 503 | `engine_unavailable`, `queue_timeout`, `web_unavailable`, `not_forgotten` | engine starting, draining, stopped or tripped; the web fetcher is not running; a conversation isn't forgotten yet; `Retry-After` |
  | 504 | `timeout` | request ran longer than `limits.request_timeout_s`, or the web fetch's deadline |

- **Request IDs**: every response has `X-Request-Id`. Send your own (`[A-Za-z0-9._:-]{1,64}`) to correlate logs
  across the web UI and the node; otherwise the node makes one.
- **No CORS headers.** Browsers cannot call the node directly; the web UI's server does.
- **Limits**: body size (`max_body_mib`, default 32), 60 s to send the body, 10 s for headers, request time
  (`request_timeout_s`, default 1 h), queue wait (`queue_timeout_s`, default 300 s).
- **Packed bodies**: a request may come with `Content-Encoding: gzip` (one `gzip`, nothing else; `request_encodings` in
  `/v1/node/info` says so). The body limit is on the unpacked size and holds while it's unpacked.
- **Streams** (`text/event-stream`) send a `: keep-alive` comment when nothing else was sent for `keepalive_s`
  (default 5 s), from the very start. Proxies such as Cloudflare close connections idle for about 100 s; a long
  prompt can take longer than that to read.

## 3. Endpoints

| Method and path | Key | What |
|---|---|---|
| `GET /healthz` | none | `{"status":"up"}` (200) when the engine is ready, else `{"status":"down"}` (503) |
| `POST /v1/chat/completions` | inference | chat, JSON or SSE |
| `DELETE /v1/chat/completions/{resume_id}` | inference | frees a paused reply that won't be resumed; 204, or 404 `resume_not_found` |
| `DELETE /v1/conversations/{id}` | inference | forgets a conversation, on disk and in memory; 204 when nothing of it is left ([Forgetting a conversation](#forgetting-a-conversation)) |
| `GET /v1/models` | inference | node models with context, slots, capabilities, thinking levels, defaults, fingerprint |
| `GET /v1/models/{id}` | inference | one model |
| `GET /v1/node/info` | inference | node version, adapter, engine name and version, uptime |
| `GET /v1/node/load` | inference | slots busy, queue, recent prompt and write speed |
| `GET /v1/node/stats` | inference | machine stats, engine state, watchdog limits and events |
| `GET /v1/node/stats/stream?interval=2` | inference | the same as SSE, every 1–10 s |
| `GET /v1/node/live` | inference | only power, temperatures and slots in use, as SSE: 10 a second while they change |
| `GET /v1/admin/engine` | admin | engine state |
| `POST /v1/admin/engine/{start,stop,restart}` | admin | `?drain_timeout_s=` (0–3600); answers 202 |
| `GET /v1/admin/settings` | admin | active, pending, last good and last failed settings, schema; `ETag` |
| `PUT /v1/admin/settings` | admin | save pending settings (applied on restart); `If-Match` |
| `GET /v1/admin/logs` | admin | `?source=engine|node&tail=200`; JSON, or SSE with `?follow=true` / `Accept: text/event-stream` |
| `GET /v1/admin/audit?limit=100` | admin | who changed what, when |
| `POST /v1/web/fetch` | key with `web` | web proxy: one outgoing HTTP request (section 12); 404 `web_disabled` when off |

## 4. Chat completions

`POST /v1/chat/completions` follows OpenAI Chat Completions.

**Request fields**

| Field | Notes |
|---|---|
| `model` | a node model ID from `/v1/models` |
| `messages` | roles `system`, `developer`, `user`, `assistant`, `tool`; content a string or parts (`text`; `image_url` in `user` messages, on models with `images`: see [Images](#images)). An assistant message may carry `reasoning_content` and `tool_calls` |
| `stream` | `true`: SSE; otherwise one JSON object |
| `stream_options.include_usage` | stream only: a last chunk with `usage` and empty `choices` |
| `max_completion_tokens` (or `max_tokens`) | **counts thinking and answer together** (OpenAI `max_completion_tokens` meaning). 1 … the model's `max_context`. Default: the model's `defaults.max_tokens` |
| `temperature` 0–2, `top_p` (0,1], `min_p` 0–1, `top_k` 0–1000, `seed` ≥ 0 | defaults from the model |
| `stop` | a string or up to 4 strings of 1–256 bytes |
| `tools`, `tool_choice` | models with `tools` only |
| `response_format` | passed to the engine; strata accepts only `{"type":"text"}` |
| `reasoning_effort` and friends | see [Thinking effort](#5-thinking-effort) |
| `thread` | remember the conversation, or go on with a remembered one: see [Sending only what's new](#sending-only-whats-new) |
| `keep` | `{"id": "…"}`: the conversation's name, to have it forgotten later: see [Forgetting a conversation](#forgetting-a-conversation) |
| `pause_after`, `resume_id` | write a long reply in parts: see [Pausing and resuming](#pausing-and-resuming) |
| `n` | must be 1 |
| `logprobs` | not supported (400 if true) |

Other OpenAI fields (`user`, `metadata`, …) are ignored.

**JSON response**

```json
{
  "id": "chatcmpl-…", "object": "chat.completion", "created": 1766300000,
  "model": "nemochonk-nano-95b-a7b_mxfp4", "system_fingerprint": "fp_3f9a…",
  "choices": [{
    "index": 0,
    "message": {"role": "assistant", "content": "…", "reasoning_content": "…", "tool_calls": [ … ]},
    "finish_reason": "stop"
  }],
  "usage": {"prompt_tokens": 1200, "completion_tokens": 340, "total_tokens": 1540,
            "prompt_tokens_details": {"cached_tokens": 1100}},
  "reasoning_effort": "high",
  "warnings": [{"code": "reasoning_effort_adjusted", "message": "reasoning_effort \"medium\" is not supported by this model; used \"high\""}],
  "timings": {"queue_ms": 0, "prompt_n": 100, "prompt_ms": 512.3, "predicted_n": 339, "predicted_ms": 9100.4}
}
```

- Thinking text is in `reasoning_content`, never mixed into `content`. It is left out when there is none.
- `content` is `null` when the reply is only tool calls.
- `finish_reason`: `stop`, `length`, or `tool_calls` (and `paused`, only when the request had `pause_after`).
- If the reply hit the token limit while still thinking (`finish_reason: "length"`, empty `content`, some
  thinking), the choice also has `"truncated_in_thinking": true`. Raise `max_completion_tokens` or lower the effort.
- `usage.completion_tokens_details.reasoning_tokens` appears when the engine reports it (strata does not yet).
- `cached_tokens`: prompt tokens the engine reused from its cache or checkpoints.
- `system_fingerprint` is the model fingerprint (see [Models](#6-models)).
- Response header `X-Reasoning-Effort` repeats the applied level.

**Streaming** (`"stream": true`): `Content-Type: text/event-stream`, one `data:` line per chunk, ending with
`data: [DONE]`.

1. Right away: a chunk with `delta: {"role":"assistant","content":""}`, plus `reasoning_effort` and any `warnings`.
2. Comments `: keep-alive` while the engine reads the prompt (and whenever nothing was sent for `keepalive_s`).
3. With `stream_options.include_usage`, when all slots are busy: a chunk with `"choices": []` and `"queued": true`, and the
   same with `false` once it has a slot. Without a wait there is neither. When it waits for a slot that is large enough
   ([slots of different sizes](#slots-of-different-sizes)), it also has `"queue": {"slots", "waiting"}` (how many slots would
   do, and how many requests wait for one of them), and it is repeated every few seconds.
4. With `stream_options.include_usage`, as soon as the prompt is read: a chunk with `"choices": []` and
   `"prompt": {"tokens", "cached_tokens", "disk_tokens", "new_tokens"}`, if the engine says so. Not on a resume.
   `disk_tokens` (here and in `usage.prompt_tokens_details`): the part of the cached tokens that was loaded from disk;
   the rest was still in memory. `new_tokens` (same places): the part of the prompt that this turn added, whatever is
   cached: the user's message or the tool results after the last assistant message; in a new chat, all but the system
   prompt and tools. Each is missing when the engine doesn't say.
5. Chunks with `delta.reasoning_content`, `delta.content` or `delta.tool_calls` (OpenAI's streaming tool call form).
6. A chunk with empty `delta` and `finish_reason` (and `truncated_in_thinking` when it applies).
7. With `stream_options.include_usage`: a chunk with `"choices": []`, `usage`, `timings`, `reasoning_effort`.
8. `data: [DONE]`.

If something fails after the stream began, the node sends `data: {"error": {…}}` and closes the stream without
`[DONE]`.

### Images

On models with `capabilities.images: true` (the engine runs with a vision projector), a **user** message can hold
images as OpenAI `image_url` parts, between its text parts. The model sees them in that order.

```json
{"role": "user", "content": [
  {"type": "text", "text": "What is in this picture?"},
  {"type": "image_url", "image_url": {"url": "data:image/png;base64,iVBORw0KGgo…"}}
]}
```

- **Uploads only.** The URL must be a base64 data URL, exactly `data:image/<type>;base64,<data>`. Links
  (`https://…`) are refused: the node never fetches anything. `image_url` may also be the URL as a plain string.
  `detail` is accepted and ignored.
- **Formats**: PNG, JPEG, GIF (first frame only) and BMP. Not WebP, HEIC/HEIF, AVIF, TIFF or SVG: convert those
  first (phone photos are often HEIC). The node reads the file's first bytes, so a WebP labelled `image/png` is
  refused too; a PNG labelled `image/jpeg` is fine, since the engine goes by the bytes.
- **Checks**: the base64 alphabet is checked over the whole string (standard alphabet, `=` padding only at the
  end, no line breaks); only the first 18 bytes are decoded, for the format. A broken image body past those
  bytes is found by the engine and comes back as `400 invalid_request` with its message.
- Only `image_url` parts. `input_image` (OpenAI Responses) and `image` (Anthropic) parts are refused with
  `invalid_request`; translate them to `image_url`.
- No limit on the number or size of images; only the body cap (`limits.max_body_mib`, 32 MiB) and the context.
  The engine itself refuses an image over 100 megapixels once decoded (a guard against tiny files that decode to
  gigabytes); that comes back as `400 invalid_request`. A 12 MP or 48 MP phone photo is well under it.
- JPEG photos are turned upright by their EXIF orientation, as browsers show them.

**Cost in tokens.** The engine shrinks an image so its longest side is at most 1540 px (it never enlarges), then
rounds each side up to a multiple of 28 px. With W × H the result:
tokens = (W/28) · (H/28) + H/28. They count in `usage.prompt_tokens` and against the context.

| Image | Seen as | Tokens |
|---|---|---|
| 512 × 512 | 532 × 532 | 380 |
| 1540 × 1540 or larger square | 1540 × 1540 | 3,080 (the most for one image) |
| 4032 × 3024 phone photo | 1540 × 1176 | 2,352 |

**Body size.** Base64 makes an image about a third larger (a 3 MiB photo is 4 MiB of JSON). OpenAI-style clients
send the whole conversation each turn, so every earlier image is sent again (unless they [send only what's
new](#sending-only-whats-new)): the 32 MiB cap is for all images of the conversation together, about 24 MiB of image files. A larger body gets `413 payload_too_large`. Shrinking
images to 1540 px on the longest side before sending costs nothing in quality (the engine does it anyway).

**Image errors** (all `400`, `param` like `messages[2].content[1]`):

| code | When |
|---|---|
| `images_not_supported` | the model has no projector (`capabilities.images: false`) |
| `remote_image_not_allowed` | the URL is not a `data:` URL (http, https, file, …) |
| `unsupported_image_format` | the media type or the bytes are not PNG, JPEG, GIF or BMP (WebP, HEIC, AVIF, TIFF, SVG, `text/plain`, …) |
| `invalid_image` | not `;base64`, extra data URL parameters, bad base64, empty, no `url`, or the bytes are no known image |
| `image_role_not_allowed` | an image in a `system`, `developer`, `assistant` or `tool` message |

**Queueing**: each engine has a fixed number of slots (`slots` in `/v1/models`). Requests beyond that wait in a
queue (`limits.max_queue`, `limits.queue_timeout_s`); a streaming request already gets its headers and keep-alives
while it waits. A full queue answers `429 queue_full`.

### Slots of different sizes

With the setting `slot_ctx` every slot has its own size, for example three of 196,608 tokens and one of 393,216. The
largest is the model's `max_context`. Callers don't choose a slot; the engine does:

- A conversation stays in the slot that still holds it, as long as it fits there. Else it gets the smallest free one with
  room for it and about 4,096 more tokens, so the large ones stay free for those that need them.
- One that outgrows its slot moves to a larger one, exactly as it is: between two requests, or in the middle of a reply. With
  `pause_after` a reply can therefore pause earlier than asked, when its slot is full. Only the end of the largest slot is a
  `length`.
- If all slots that are large enough are busy, the request waits for those only. Others go on meanwhile, also ones that came
  later. It counts as `queued`, `limits.queue_timeout_s` applies, and the wait is part of `queue_ms`.

### Pausing and resuming

A reply can be written in parts, so that a long one doesn't keep a slot while others wait. The caller decides when to go
on; the node keeps no queue of paused replies. Both fields need `"stream": true`. Requests without them behave as ever.

| Field | Meaning |
|---|---|
| `pause_after` | pause once this response has this many tokens (1 or more) |
| `resume_id` | go on with this paused reply. Send only `model`, `stream`, `pause_after` and `stream_options` with it: `messages` is refused, anything else is ignored, since the engine kept the first request |

1. Send a normal request with `"pause_after": 8192`.
2. If the reply isn't over by then, the stream ends as usual, but its last choice has `"finish_reason": "paused"` and a
   `"resume_id": "rsm_…"`. The slot is free.
3. Send `{"model": "…", "stream": true, "resume_id": "rsm_…", "pause_after": 8192}` when it may go on. Each pause gives a
   new `resume_id`; repeat until another `finish_reason` comes.

- **The parts joined are the reply**: the next part goes on with the very next token, also inside thinking, a tool call
  (its deltas go on with the same `index`, without `id` and `name`), a character or a possible stop sequence. Sampler
  settings, the random state and `max_completion_tokens` (over all parts) carry on too.
- A part can be a few tokens longer than `pause_after` (the engine pauses between two steps, and a step can write up to
  6 tokens), and shorter only when the reply ends. An engine that can't pause ignores `pause_after`, and so may one
  that has no room for another paused reply: the reply then simply goes on.
- **Each part is a response of its own**: it has its own `id`, first chunk, `usage` and `timings`. `completion_tokens`
  and `predicted_n` count that part, so they add up. `prompt_tokens` of a later part is all the text before it, and
  `prompt_n` the tokens that had to be read again (0 when the slot still held the conversation). `reasoning_effort` and
  `warnings` come with the first part only, and `truncated_in_thinking` looks at the last part only.
- **A `resume_id` works once.** The engine keeps a paused reply in memory for an hour (strata: at most 64 of them, 128 MiB),
  and loses it when it restarts. An unknown, used or expired id gives `resume_not_found`, as an `error` event since the
  stream has begun. `queue_full` (429) and `queue_timeout` leave the paused reply as it was: try again.
- Free a paused reply you won't resume: `DELETE /v1/chat/completions/{resume_id}`.

### Sending only what's new

OpenAI-style clients send the whole conversation each turn, pictures included. The node can remember it instead, so that
the next request brings only the messages that came since. Nodes with `capabilities.threads: true` in `/v1/node/info` can.

```json
{"model": "…", "thread": {"scope": "u1"}, "messages": [ALL MESSAGES]}
{"model": "…", "thread": {"scope": "u1", "base": "f68f0793…"}, "messages": [ONLY THE NEW ONES]}
```

1. With `thread`, the node remembers the request's messages. The answer's header `X-Thread` has the **name** of the
   conversation up to the last message of the request (64 hex digits). Without that header it isn't remembered.
2. The next request sends that name as `thread.base`, and the messages after it: first the assistant message that was the
   answer, in the client's own words, then the new ones. The node never adds an answer by itself: what the model reads is
   what the client sends. All other fields, tools included, come with each request (packed, 40 KB of tools are 8 KB).
3. `409 thread_unknown`: the node doesn't have it. It says so before the request waits for a slot or anything runs. Send
   all messages, once.

**Names.** `name₀` = SHA-256 of the text `inference-thread-v1`; `nameᵢ` = SHA-256 of the 32 bytes of `nameᵢ₋₁` followed by
message *i*. A message is the bytes of its JSON object exactly as they stand in the (unpacked) body, from `{` to `}`; spaces
and commas between messages don't count. Nothing is normalised: another key order, `\u00e9` for `é` or `1.0` for `1` is another
message, and so gets another name, never a wrong answer. [`thread-cases.json`](../web/server/test/thread-cases.json) has
examples; the tests of the node, the web server and the example client read it.

- **Every name on the way works as a base**, not only the last: to write the last message anew, to branch, or to ask once
  more (with `messages` empty or left out). Clients can compute the names of all beginnings themselves.
- **Scope** (up to 128 of `A-Z a-z 0-9 _ -`): conversations are only found with the same node key and the same scope.
  For all others the answer is the same `thread_unknown` as for one that never was. A caller that serves several people gives
  each their own scope.
- **How long**: in memory only, until `threads.ttl_s` (default 10 minutes) after the last request with it has ended. Never on disk or in
  a log, and gone with a restart (`started_at` in the info changes).
- **How much**: `threads.max_mib` (default 256) over all scopes. What conversations have in common is kept once. When it's
  full, the oldest go first, of the scope that has the most. A conversation that doesn't fit at all is answered, but not
  remembered. Nor is anything while the machine, or the unit's own memory limit, is nearly out of memory: everything is dropped then.
- **Limits** hold for the whole: remembered and new messages together may have `limits.max_body_mib`.
- With `resume_id`, `thread` with the same scope and the name of the request's conversation as `base` only keeps it from
  running out while a long reply is written in parts. There it is never an error.
- Requests without `thread` are answered as ever, and nothing of them is remembered.

### Forgetting a conversation

What a conversation leaves behind here makes its next turn quick: the engine's saved points on disk, its rows on the graphics
card, paused replies, and what is remembered for `thread`. All of it is pushed out sooner or later. When it has to go now,
because someone deleted the chat, it needs a name. Nodes with `capabilities.forget: true` in `/v1/node/info` can do that.

```json
{"model": "…", "keep": {"id": "0f8c2a…"}, "messages": […]}
```

1. Each request of the conversation carries the same `keep.id`: 1 to 128 of `A-Z a-z 0-9 _ -`, random, made for this and used
   for nothing else. Titles and the like count too, since they are made from the same words. A copy or branch gets an id of its own.
2. `DELETE /v1/conversations/{id}`, with the same key: nobody else's requests are found with it.
3. **204**: nothing that only this conversation had is left on this node, also after a power cut. The same when nobody knows
   the id, and when it's asked again.

- **What others need stays.** Saved points and remembered messages know all the conversations that go on from them. A beginning
  that several share, such as a system prompt, goes with the last of them.
- **Requests without `keep`** (other API users) are nobody's: what they saved stays until it's pushed out, and so does a
  beginning that they share with a conversation that is forgotten.
- **Anything but 204 means that it isn't done.** Ask again later, as often as it takes. `503 engine_unavailable`: the engine isn't
  running, and its files can't be cleaned without it (what the node itself remembers is gone already). `503 not_forgotten`: a
  request is still ending, or a file could not be removed. `501 forget_unsupported`: this engine never can. The node keeps no
  list of what is still to do: the caller has to. An answer takes well under a second as a rule, and never more than 30 s.
- **Its requests end.** Those that run or wait get `410 conversation_deleted` (in a stream as an `error` event), and so does one
  that comes later: an id that was deleted is never used again. A `resume_id` of it is `resume_not_found`.
- **With `resume_id`** no `keep` is needed: a paused reply belongs to the conversation of its first request.
- `capabilities.forget` is `false` until the engine has been ready once since the node started. Read it again then.
- Ids are in no log. The engine gets and saves only hashes of them.
- With this, the engine only keeps saved points of its own build and settings: those of others are removed when it starts, since
  nothing could be forgotten in them.
- What was deleted is overwritten in memory and on the card. On an SSD, a file that is removed is gone for good when the
  drive has been trimmed (`fstrim.timer`, weekly on most systems).

**Cancelling**: when the client disconnects, the node cancels the engine request. Strata notices at its next
write, so a request cancelled during a long prompt still finishes reading the prompt (its slot stays busy
until then); writing stops at once.

## 5. Thinking effort

### Levels

The node contract uses OpenAI's `reasoning_effort` vocabulary, in order:

`none` < `minimal` < `low` < `medium` < `high` < `xhigh`

`max` is accepted as another name for `xhigh` (Anthropic and some chat templates use it).

### Per model

Each node model lists, in its config, the canonical levels it supports and the engine value for each
(`thinking_levels`), and a default (`defaults.reasoning_effort`). `/v1/models` shows `thinking.levels`,
`thinking.default` and `thinking.can_disable`. Only engine values the model's chat template really accepts are used.

**NemoChonk Nano 95B**, without a [budget](#levels-with-a-budget), read from the GGUF chat template and the engine source:

| Canonical | Engine value | Chat template | What the model sees |
|---|---|---|---|
| `none` | `none` | not in the template | the engine leaves out `[MODEL_SETTINGS]` and ends the prompt with an empty `[THINK][/THINK]`, so the answer starts without thinking |
| `minimal` | → `low` | | nearest supported (tie between `none` and `low`: never turns thinking off) |
| `low` | `low` | yes | `[MODEL_SETTINGS]{"reasoning_effort": "low"}` |
| `medium` | → `high` | | nearest supported (tie between `low` and `high`: the higher one) |
| `high` | `high` | yes (template default) | `{"reasoning_effort": "high"}` |
| `xhigh` | `max` | yes | `{"reasoning_effort": "max"}` |

The template raises an error for anything but `low`, `high` and `max`; the strata engine does not check and would
pass `medium` through as text the model was not trained on. The node's mapping prevents that.

### Levels with a budget

A level can limit how much the model thinks, with notes that the engine writes into the thinking to say how much is used.
That's how `minimal` becomes a level of its own: the model thinks as on `low`, but only for about 1,000 tokens. Optional, in
the model's config, only with the `pyroclast` adapter; [`node/config.pyroclast.example.json`](../node/config.pyroclast.example.json)
has it all:

```json
"thinking_levels": { "none": "none", "minimal": "low", "low": "low", "high": "high", "xhigh": "max" },
"thinking_budgets": {
  "minimal": {
    "tokens": 1024,
    "notes": [
      { "at_percent": 0, "text": "I'll keep this short.\n\n" },
      { "at_percent": 90, "text": "\n(My thinking budget is almost used up. I'll wrap up now.)\n" },
      { "at_percent": 100, "text": "\n(My thinking budget is used up. I'm answering now.)\n" }
    ]
  }
}
```

- **`tokens`**: the most the model thinks in one request, 100 to 1,048,576. Each step of a longer job (after a tool call) is a
  request of its own.
- **`notes`**: up to 16, in order, each at a share of the budget: `0` comes first of all, `100` is the last sentence when the
  budget is used. A text has up to 1,000 bytes; line breaks (`\n`) put it on lines of its own. Without notes, thinking just ends
  at the budget. They are
  fixed texts: nothing from a request goes into them.
- **Measure a change of the words.** On 64 hard questions "I'll keep this short." was right about as often as a longer
  sentence (47 and 53), but the label "(Thinking budget: 1024 tokens.)" only 36 times.
- Any level in `thinking_levels` but `none` can have one. A mistake stops the node at its start and says where it is.
- The notes are part of the thinking: they come in `reasoning_content`.
- The engine has to [know budgets and notes](engine-requirements.md#thinking). Strata doesn't, so its adapter refuses the setting.
- Without the setting, `minimal` becomes the nearest level, as in the table above.

### How a request names a level

The first of these that is present wins:

1. `reasoning_effort` — OpenAI Chat Completions
2. `reasoning.effort`, then `reasoning.enabled` — OpenRouter / OpenAI Responses style
3. `chat_template_kwargs.reasoning_effort` — vLLM / llama.cpp
4. `chat_template_kwargs.enable_thinking` — vLLM / llama.cpp (Qwen style)
5. `enable_thinking` — top level, some clients

`enable_thinking: false` or `reasoning.enabled: false` means `none`. `true` without a level means the model's
default, or its lowest thinking level when the default is `none`. Nothing at all means the model's default. An
unknown value is `400 invalid_request` with `param: "reasoning_effort"`.

### Mapping rules

1. A supported level is used as is.
2. `none` on a model that cannot turn thinking off → its lowest level.
3. Any other unsupported level → the nearest supported **thinking** level; on a tie, the higher one (quality first).
   A request that asks for thinking never gets it turned off.
4. A model without thinking ignores the level (applied: `none`).

When the level was changed, the response has a `reasoning_effort_adjusted` warning. The applied level is always in
`reasoning_effort` (response body, first stream chunk, usage chunk) and in the `X-Reasoning-Effort` header.

### Token limits

`max_completion_tokens` covers thinking and answer. Higher efforts think longer: give them room. A reply that ran
out while thinking has `truncated_in_thinking: true` (see above).

## 6. Models

```json
{"object": "list", "data": [{
  "id": "nemochonk-nano-95b-a7b_mxfp4", "object": "model", "created": 1765000000, "owned_by": "gpu-node-1",
  "status": "ready", "max_context": 307200, "slots": 2,
  "capabilities": {"thinking": true, "tools": true, "images": false},
  "thinking": {"levels": ["none", "low", "high", "xhigh"], "default": "low", "can_disable": true},
  "defaults": {"max_tokens": 16384, "reasoning_effort": "low", "temperature": 1.0},
  "fingerprint": "fp_3f9a0c1d2e4b5a69"
}]}
```

- **ID rule**: 1–64 characters of `a-z`, `0-9`, `.`, `_`, `-`, starting and ending with a letter or digit
  (e.g. `qwen-3-8-flash-next_iq4_xxs`). Display names belong to the web UI.
- `max_context` and `slots` come from the engine's active settings (`ctx` and `slots`, or `slot_ctx`: then the
  largest size and their number), so they always match what runs.
- `status` is `ready` or `unavailable` (engine not ready).
- `capabilities.images` is `true` exactly when the engine runs with a vision projector (`mmproj` in the config).
- **Fingerprint**: a short hash of the weights (size, mtime, first and last MiB of every shard, and of the vision
  projector when there is one), the adapter, and
  what changes the numbers: KV type, layer bits, MXFP4-only path, and the engine binary. It does not change with
  context length, slots or speed settings. Two nodes with the same fingerprint should give the same output for the
  same request and seed. It is also each reply's `system_fingerprint`.
- The weights and projector paths are never sent.

## 7. Node info, load and stats

**`GET /v1/node/info`**: `name`, `version`, `api_version`, `go_version`, `started_at`, `uptime_s`, `adapter`,
`engine: {name, version, state}`, `capabilities: {chat, web_fetch, threads, forget, live}`, `threads: {ttl_s, max_bytes}`,
`request_encodings` (`["gzip"]`) and `web: {enabled, methods}`. Older nodes have neither `threads`, `forget`, `live` nor `request_encodings`. The web UI finds
proxy nodes by `capabilities.web_fetch`. A proxy-only node has `adapter: "none"`, engine state `none` and
`capabilities.chat: false`.

**`GET /v1/node/load`** (for picking a node):

```json
{"object": "node.load", "state": "ready", "accepting": true, "slots": 2, "slots_busy": 1, "queued": 0, "max_queue": 16,
 "recent": {"requests": 20, "prompt_tok_s": 1450.2, "write_tok_s": 31.4, "requests_total": 812, "failed_total": 3}}
```

`recent` is token-weighted over the last 20 finished requests; speeds are `null` until there is data.

`slot_list` is there when the engine says it: for each slot `{"ctx": 196608, "tokens": 51200, "busy": true}`, its size, how
many tokens it holds, and whether a request has it. At most a second old. A slot that is free still holds its last
conversation, so that it goes on quickly. Nothing says whose it is.

`last_trip` is there once the watchdog has stopped the engine, until the node itself starts anew:
`{"time": "…", "reason": "low RAM: 1.46 GiB available", "low_ram": true, "restarts": true}`. `restarts` says that the engine is off
and [starts again by itself](#after-low-ram); with `false` it's back already, on its way, or stays off until an admin starts it (see `state`).

`context_room` is there when the slots share one room: so many tokens can the conversations have together that are read or
written at the same time. `ctx` is then only the limit for each: four slots of 458,752 may have room for 500,000 together.
Whoever sends requests should count, and let long conversations take turns with `pause_after`; what doesn't fit waits in the
engine.

**`GET /v1/node/stats`**: `cpu` (`usage_pct`, `per_core_pct`, `cores`, `temp_c`, `load`), `memory` (bytes: total,
available, used, swap total, swap used), `gpus` (per AMD GPU: `pci`, `integrated`, `vram_used_bytes`, `vram_total_bytes`,
`busy_pct`, `temp_edge_c`, `temp_hotspot_c`, `temp_mem_c`, `power_w`, `power_limit_w`, `fan_rpm`, `fan_pct`,
`sclk_mhz`, `mclk_mhz`; `null` when a card does not report a value), `disks` (by role: `root`, `state`,
`checkpoints`; free and total bytes, no paths), `checkpoints` (`enabled`, `bytes`, `files`), `engine` (state,
since, slots busy, queue, last error, last exit), `watchdog` (`active`, limits, the last events and `last_trip`, as in `load`, or `null`; not active on a
proxy-only node), `threads` (`enabled`, `bytes`, `max_bytes`, `ttl_s`, `conversations`, `messages`: how much is remembered),
`web` (`enabled`; when on also `fetcher` `up`/`down`, `active`, `requests_total`,
`failed_total`, `refused_total`).

Power limit and fan are **read-only**. No endpoint or setting changes them.

**`GET /v1/node/stats/stream?interval=2`**: the same object as `event: stats` every `interval` seconds (1–10).

**`GET /v1/node/live`**: what changes from moment to moment, as `event: live` (`capabilities.live` says that a node has it):

```json
{"gpu_w": 287, "soc_w": 42.6, "temp_edge_c": 43, "temp_hotspot_c": 64, "temp_mem_c": 72, "slots_busy": 1}
```

`gpu_w` is the graphics cards' power added up. `soc_w` is the power that a chip in the processor reports (`integrated` in
`gpus`: it has no power limit of its own); on AMD's that is **the whole processor**, not only its graphics. Each temperature is
the highest of all chips. `null` when nothing reports it.

How often one comes:

| When | Readings |
|---|---|
| it changes fast: the power moves by 20 W and a fifth, the heat by 3 °C, or a request began or ended, and for 2 s after | 10 a second |
| otherwise, and always while a request has a slot | 1 a second |
| after 5 minutes without a request or a change | one every 2 s |
| after 10 minutes | one every 4 s |

A request that takes or leaves a slot brings a reading at once. The power swings by about a twentieth while the model
writes; that is no change. All who listen share the same readings, and with nobody there nothing is read.

## 8. Admin

### Engine

`GET /v1/admin/engine`:

```json
{"state": "ready", "since": "…", "adapter": "strata", "engine": {"name": "strata-nemochonk", "version": "0.1.85"},
 "slots": 2, "max_context": 307200, "slots_busy": 0, "queued": 0, "operation": "", "last_error": "",
 "last_exit": {"time": "…", "code": -1, "signal": "terminated", "reason": "restarted by admin"},
 "restart_required": false, "started_at": "…"}
```

`last_trip` is there after a stop by the watchdog, as in [`load`](#7-node-info-load-and-stats).

States: `stopped`, `starting`, `ready`, `draining`, `stopping`, `failed` (did not start, or exited on its own),
`tripped` (stopped by the watchdog).

`POST /v1/admin/engine/start|stop|restart[?drain_timeout_s=N]` answers **202** at once with the state; poll
`GET /v1/admin/engine` (or the stats stream). Stop and restart **drain** first: new requests get
`503 engine_unavailable` with `Retry-After`, running ones may finish for up to `drain_timeout_s` (default
`limits.drain_timeout_s`), then they are cancelled and the engine gets SIGTERM (SIGKILL after
`engine.stop_timeout_s`). Only one operation runs at a time (`409 operation_in_progress`). Start is refused while a
watchdog limit is still exceeded (state `failed`, `last_error` says why). Stop also works while the engine is off and would
[start again by itself](#after-low-ram), or is just doing so: then it stays off.

### Settings

The adapter defines typed settings with ranges or fixed lists; there is no free-text argument. Paths (engine
binary, model, checkpoint folder) are only in the config file, never in the API.

`GET /v1/admin/settings` returns `version` (also the `ETag`), `active`, `pending`, `last_good`, `last_failed`,
`restart_required`, `updated_at`, and `schema` (JSON Schema 2020-12, ready to draw a form). While an engine runs that says it,
also `memory: {token_bytes, slot_bytes}`: what each token of a slot's size takes with the settings that run, and each slot
besides, at most. It is memory of the card, but the model's parts that no longer fit there go to RAM, so RAM is what gets less.

`PUT /v1/admin/settings` with `{"settings": {…every field…}}` and optionally `If-Match: "<version>"`:

- invalid → `400 invalid_settings` with `details: [{field, message}]`; unknown fields are refused too;
- valid → saved as `pending` (or cleared, if equal to the active settings); applied at the next start/restart;
- `If-Match` mismatch → `412`.

On start, the node uses `pending` if present. If the engine does not become healthy, the node records
`last_failed` and starts again with `last_good` (rollback); `last_error` says so.

**Strata settings**

| Setting | Type | Range | Default | Engine |
|---|---|---|---|---|
| `ctx` | integer | 4096–1048576 | 307200 | `--ctx` |
| `slots` | integer | 1–8 | 2 | `--slots` |
| `slot_ctx` | string | empty, or 1 to 8 sizes of 4096–1048576 with commas: `196608,196608,393216` | empty | `--slot-ctx` instead of `--ctx` and `--slots` |
| `kv` | string | `bf16`, `q8_0`, `q4_0` | `q8_0` | `--kv` |
| `chunk` | integer | 0–65536 (0 auto) | 12288 | `--chunk` |
| `cpu_threads` | integer | 0–256 (0 auto) | 8 | `--cpu-threads` |
| `lookup` | integer | 0–16 (0 off) | 6 | `--lookup` |
| `vram_reserve_gb` | number | 0–16 | 1.0 | `--vram-reserve-gb` |
| `promote` | integer | 0–64 (0 off) | 0 | `--promote` |
| `expert_profile` | string | `auto`, `off` | `off` | `--expert-profile` |
| `ckpt` | boolean | | true | `--ckpt-dir <config engine.ckpt_dir>` |
| `ckpt_pool_gb` | integer | 1–4096 | 64 | `--ckpt-pool-gb` |
| `ckpt_min_free_gb` | integer | 0–4096, above the watchdog disk limit | 20 | `--ckpt-min-free-gb` |
| `ckpt_chunk` | integer | 256–65536 | 2048 | `--ckpt-chunk` |
| `layer_bits` | integer | 6 or 8 | 6 | `STRATA_LAYER_BITS=all:N` |
| `pcie_cold_prefill` | string | `auto`, `off`, `on` | `on` | `STRATA_PCIE_COLD_PREFILL` |
| `mxfp4_only` | boolean | | true | `STRATA_MXFP4_ONLY` |
| `adapt` | boolean | | true | `STRATA_ADAPT` |
| `pass_convs` | integer | 2–4 | 4 | `STRATA_PASS_CONVS` (engine 2026.12.5 or later) |
| `slot_plan` | string | `block:count,…` or empty | `4:45,5:60,7:95,8:60,9:70,10:30` | `STRATA_SLOT_PLAN` |

**Pyroclast settings** (`engine.adapter: "pyroclast"`; it speaks the same HTTP as strata)

| Setting | Type | Range | Default | Engine |
|---|---|---|---|---|
| `ctx` | integer | 4096–1048576 | 131072 | `--ctx`: the longest conversation; the slots share the memory |
| `slots` | integer | 1–8 | 4 | `--slots` |
| `kv` | string | `f16`, `int8`, `k6v4`, `q4_0` | `int8` | `--kv`; with `f16` and `int8` several write in one pass, with the others they take turns |
| `chunk` | integer | 256–16384 | 16384 | `--chunk` |
| `draft` | boolean | | true | `--draft <config engine.draft_dir>`, or `off` |
| `guess` | integer | 0–3 (0 off) | 3 | `--guess` |
| `swaps` | integer | 0–256 | 16 | `--swaps` |
| `cpu_threads` | integer | 0–16 (0 auto) | 8 | `--threads` |
| `vram_reserve_gb` | number | 0–16 | 1.5 | `--reserve` |
| `ram_gb` | integer | 0–1024 (0 = what is free at the start) | 38 | `--ram` |
| `park_gb` | integer | 0–1024 | 0 | `--park`: RAM for conversations that are set aside |
| `ssd` | string | `auto`, `on`, `off` | `off` | `--ssd` |
| `ckpt` | boolean | | true | `--chats-dir <config engine.ckpt_dir>`; off: `--chats-gb 0`, which also removes what was saved |
| `ckpt_pool_gb` | integer | 1–4096 (GiB) | 64 | `--chats-gb` |
| `ckpt_min_free_gb` | integer | 0–4096 (GiB), above the watchdog disk limit | 20 | `--chats-free-gb` |
| `ckpt_nobody` | boolean | | true | `--chats-nobody`: also save requests without `keep`, until they are pushed out |

The engine always listens on 127.0.0.1 at `engine.internal_port`. `ckpt_min_free_gb` must be above the watchdog's
disk limit, so the engine stops writing checkpoints before the watchdog has to stop the engine.

### Logs and audit

`GET /v1/admin/logs`: the last lines (up to 2000 kept) of the engine's output and the node's own JSON log, each
`{seq, time, source, text}`. With `?follow=true` or `Accept: text/event-stream`, an SSE stream of `event: log`.

`GET /v1/admin/audit`: engine actions and settings changes, newest last:
`{time, request_id, actor (key name), source (client address), action, old, new, result}`. Kept in
`audit.jsonl` in the state folder.

## 9. Watchdog

A port of the experiments' `guard.py`, with the same limits. Every `interval_ms` (500) while the engine runs:

| Check | Limit (default) | Stops with |
|---|---|---|
| RAM available | below `floor_ram_gib` 1.2 GiB: **at once** | SIGKILL |
| RAM available | below `min_ram_gib` 2.5 GiB | SIGKILL |
| Swap growth since the engine started | over `max_swap_growth_gib` 2 GiB | SIGTERM |
| GPU edge | over `max_edge_c` 95 °C | SIGTERM |
| GPU hotspot (junction) | over `max_hotspot_c` 108 °C | SIGTERM |
| GPU memory | warning at `warn_vram_c` 94 °C, stop at `max_vram_c` 99 °C | SIGTERM |
| Free disk (root, state and checkpoint filesystems), every 10th check | below `min_disk_gib` 15 GiB | SIGTERM |

Two readings in a row past a limit stop the engine (the RAM floor: one). The GPU is the AMD card with the most
VRAM, or `watchdog.gpu_pci`. A stop sets the state to `tripped`, records the reason in `last_exit` and the
watchdog events. After low RAM the engine starts again by itself; after anything else it stays off until an admin starts it.
Limits are read-only from the API.

### After low RAM

Low RAM passes: the engine's own end frees most of it, or another program is done. So the node starts the engine again by itself.
Heat, swapping, a full disk or an engine that ended on its own need a person, and nothing is started.

- **When:** the engine's process is gone, and for 15 seconds in a row there was enough RAM and nothing else that would refuse a start.
- **Enough RAM** is what the engine takes, plus `min_ram_gib`, plus 1 GiB, so that it isn't stopped again at once. What it takes: with
  pyroclast `ram_gb` + `park_gb`; with strata, or `ram_gb` 0, what was gone when it was last ready (nothing, if it never was).
  `last_error` says how much that is. It waits for as long as it takes.
- **How often:** 3 times in an hour and 6 in 6 hours. The second within an hour waits 1 minute instead of 15 seconds, the third 4. Then the
  engine stays off until an admin starts it. Such a start that fails is tried again too, and counts.
- **With which settings:** those it ran with. What an admin saved for the next restart still waits for one.
- **An admin decides:** any start, stop or restart by an admin ends it. After a stop the engine stays off. The count begins anew.
- **To turn it off:** `"restart_on_low_ram": false` under `watchdog` in the config. Without the field it's on.

What was counted is in memory only: a new start of the node begins at 0.

## 10. Configuration

A JSON file, by default `~/.config/inference-node/config.json`, mode 0600 (the node refuses files writable by
others). See [`node/config.example.json`](../node/config.example.json). Unknown fields are errors.

- `node.name`, `listen` (address, port, optional `tls_cert`/`tls_key`), `allowed_sources`, `keys`.
- `limits`: body size, queue, timeouts, keep-alive, drain.
- `threads` (optional): how much of the conversations is remembered ([Sending only what's new](#sending-only-whats-new)):
  `max_mib` (256; 0 = off) and `ttl_s` (600). With a full store the node's process took 375 MB instead of 14 (measured).
- `engine`: `adapter`, `binary`, `env` (fixed environment, e.g. `LD_LIBRARY_PATH`; `STRATA_*` are settings),
  `internal_port`, `ckpt_dir` (`auto` = `~/.cache/nemochonk-ckpt`, a path, or empty for none), `autostart`,
  timeouts (`stop_timeout_s`: 15, for `pyroclast` 30), and the initial `settings`. `pyroclast` also has `draft_dir` (the
  folder of the draft head, or empty), takes no `auto` as `ckpt_dir`, and needs `PYROCLAST_HIP` (the path of
  `libamdhip64.so`) in `env`: [`node/config.pyroclast.example.json`](../node/config.pyroclast.example.json).
  `settings.json` holds the settings of one adapter: use another `state_dir` when you change it.
- `engine.other_ckpt_dir`: the folder in which the engine that is **not** in use saved conversations. Each engine only
  knows its own folder, so a deletion doesn't reach the other one: the node **empties it at every start**, before its
  engine starts. Only files whose names are that engine's own go, no link is followed, and nothing is removed while an
  engine still uses the folder. The log says how many files and bytes; if not all could be removed, it says that as an
  error and the node goes on. The root, a home folder, the folder in use and one that contains the state folder, the
  engine or the model are refused as a mistake in the config.
- `models`: one per engine for strata: `id`, `weights`, `mmproj` (vision projector GGUF, absolute path; empty or
  absent = no images), `capabilities` (`tools`), `defaults`, `thinking_levels`, and optionally
  `thinking_budgets` ([levels with a budget](#levels-with-a-budget)). Images are on exactly when
  `mmproj` is set; an old `capabilities.images` field is still accepted but must agree with `mmproj`.
- `watchdog`: limits above, and `restart_on_low_ram` (true): [start again after low RAM](#after-low-ram).
- `web` (optional, off by default): `enabled`, `fetcher_url` (default `http://127.0.0.2:8095`, loopback only),
  `fetcher_secret_file` (absolute path, mode 600), `max_concurrent` (4), `timeout_s` (30). See section 12.
- **Proxy-only node**: `"engine": {"adapter": "none"}`, `"models": []` and `web.enabled: true`. Every other
  engine field is ignored.
- `state_dir`: where `settings.json` (admin changes) and `audit.jsonl` live; default: the config file's folder.
  `settings.json` wins over `engine.settings` once it exists; delete it to start again from the config.

Commands: `node serve [-config FILE]`, `node webfetch -config FILE` (the web fetcher, section 12),
`node keygen [-role both|inference|admin|web]`, `node hash-key -role ROLE -name NAME [-web]`, `node version`.

**Running it**: the engine needs the GPU device files (`/dev/kfd`, `/dev/dri/renderD*`), so the user running the
node must be in the `render` (and `video`) group, or run the node as a systemd service with
`SupplementaryGroups=render video`. A service is the better home anyway: `MemoryMax=` caps node and engine together,
and sandboxing (`ProtectSystem=strict`, `ProtectHome=read-only` with `ReadWritePaths=` for the state and checkpoint
folders, `IPAddressAllow=` for the clients) limits what the engine can touch. The engine dies with the node.
See [running-the-node.md](running-the-node.md) for the unit and install steps; the service is the chosen way.

When a node is reachable from the internet, put it behind TLS (`listen.tls_cert`/`tls_key`, or a TLS proxy) and
set `allowed_sources` where you can.

## 11. Notes for the web UI

How the web UI uses all this (choosing a node, configuring one, where the keys are): [web-nodes.md](web-nodes.md).

- **Display models** map to a list of node model IDs. A display model offers only the thinking levels that **all**
  its node models support (`thinking.levels` intersection), and its default is the most common node default that
  is in that set.
- **Picking a node**: `GET /v1/node/load` (`accepting`, free slots, queue, recent speeds); `/v1/node/stats` for
  temperatures if wanted. Prefer the same node for a session: the engine reuses cached prompt prefixes
  (`cached_tokens`).
- **Translating other APIs to the node**:

  | Client sends | Send to the node |
  |---|---|
  | OpenAI `reasoning_effort` | as is |
  | OpenAI Responses / OpenRouter `reasoning: {effort}` | `reasoning_effort` = effort |
  | Anthropic `thinking: {type: "disabled"}` | `reasoning_effort: "none"` |
  | Anthropic `thinking: {type: "enabled", budget_tokens: N}` | by N: 0 → `none`, ≤1024 → `minimal`, ≤4096 → `low`, ≤16384 → `medium`, ≤32768 → `high`, more → `xhigh` |
  | Anthropic effort setting (`low`, `medium`, `high`, `max`) | same name; `max` → `xhigh` (check the field name against Anthropic's current docs when building the translation) |
  | Gemini `thinkingConfig.thinkingBudget` | the same thresholds; `-1` (dynamic) → leave unset (model default) |
  | Qwen / vLLM `enable_thinking: false` | `reasoning_effort: "none"` |

  The node also understands most of these itself (section 5), but sending `reasoning_effort` keeps it explicit.
  The node then maps to the nearest supported level and reports the applied level and any warning.
- **Anthropic-style output**: `reasoning_content` → a `thinking` block; `content` → a `text` block.
- **Token limits**: Anthropic `max_tokens` with thinking includes the budget too, so pass it as
  `max_completion_tokens`.
- **Images**: send uploads as `image_url` data URLs in user messages (see [Images](#images)). Convert HEIC/WebP
  to JPEG or PNG and shrink to 1540 px on the longest side before sending; all earlier images count again each
  turn, so keep the conversation's images under about 24 MiB together.
- **Only what's new**: the web server uses `thread` for all of its callers, with a scope made of the person's id
  (`web/server/src/nodes/threads.ts`). It keeps names, never content.
- **Long replies in turns**: with more chats than slots, send `pause_after` and let someone else write between two parts
  (see [Pausing and resuming](#pausing-and-resuming)). `limits.request_timeout_s` applies to each part. With slots of
  different sizes, `queue` in the `queued` chunk says how many share the slots that are large enough.
- Use streaming for long prompts: a non-streaming request sends no bytes until the reply is done, and proxies may
  cut it.

## 12. Web proxy

Optional, off by default. The web UI's chat tools (`web_search`, `open_page`, and the pictures in answers) can send their HTTP requests through a
node, so websites see the node's connection instead of the web server's. **The logic stays on the web server**
(search parsing, page extraction, which links may be opened); the node only makes the request and returns the raw
reply.

**How it runs.** The node does not fetch anything itself. It checks the key, the request shape and the URL, limits
how many fetches run at once (`web.max_concurrent`), logs, and forwards to the **fetcher**: the same binary run as
`node webfetch`, a separate service listening on 127.0.0.2 only, with its own sandbox (internet yes, private ranges
no, no GPU, no writable files). So the engine, a child of the node, stays offline. The node authenticates to the
fetcher with a shared secret (a file both read) and connects from 127.0.0.2, so the fetcher's firewall can keep
127.0.0.1, where the engine listens, closed. See [running-the-node.md](running-the-node.md#web-proxy).

**`POST /v1/web/fetch`** (key with the `web` permission):

```json
{"url": "https://example.com/page", "method": "GET",
 "headers": {"accept": "text/html", "accept-language": "en"},
 "max_bytes": 2097152, "timeout_ms": 15000, "max_redirects": 5}
```

| Field | Notes |
|---|---|
| `url` | http or https, up to 4096 characters |
| `method` | `GET` (default) or `POST`. POST only to the fetcher's allowlist of exact URLs (`post_allow`, default: the MCP endpoints of Parallel, Keenable and Exa; scheme, host, port and path must match, any query) |
| `body` | POST only: JSON text, up to 64 KiB |
| `headers` | only `accept`, `accept-language`, and for POST `content-type: application/json`. Anything else is refused, `user-agent`, `cookie` and `authorization` included |
| `max_bytes` | body cap after decompression; default 2 MiB, at most the fetcher's `max_body_mib` (4). A longer body is cut and `truncated` is true |
| `timeout_ms` | one deadline for DNS, connect, TLS, redirects and body; default 15000, at most `web.timeout_s` and the fetcher's `timeout_s` |
| `max_redirects` | 0–5, default 5. POST never follows redirects. A redirect past the limit is `502 fetch_failed` |

Reply (200, whatever HTTP status the site answered; the caller decides what a 404 means):

```json
{"object": "web.fetch", "status": 200, "url": "https://example.com/page", "content_type": "text/html; charset=utf-8",
 "body_base64": "PCFkb2N0eXBl…", "bytes": 1256, "truncated": false, "redirects": 0, "ms": 182}
```

`url` is the final URL after redirects. Errors: `400 invalid_request`, `403 blocked` (with the reason, e.g.
`address not allowed (private)` or `redirected to http://127.0.0.1:8090, which is not allowed: …`),
`404 web_disabled`, `429 web_busy`, `502 fetch_failed`, `503 web_unavailable` (fetcher not running), `504 timeout`.

**What the fetcher allows.** It never trusts its caller, the node included:

- http and https only; no user name or password in the URL; ports 80, 443, 8080 and 8443 only.
- No local names: `localhost`, single labels, `.local`, `.internal`, `.lan`, `.home.arpa`, `.ts.net`, `.onion`,
  `.test` and similar; no odd IPv4 forms (`127.1`, `0x7f.0.0.1`, `2130706433`).
- **Public addresses only.** IPv4: not this-network 0/8, private 10/8, 172.16/12 and 192.168/16, CGNAT and
  Tailscale 100.64/10, loopback 127/8, link-local 169.254/16, multicast 224/4, reserved 240/4, and the IETF,
  documentation, benchmarking, 6to4-relay, AS112 and AMT blocks. IPv6: global unicast 2000::/3 only (so no
  loopback, unspecified, unique local fc00::/7, link-local, site-local, multicast, NAT64 64:ff9b::/96 and
  64:ff9b:1::/48, IPv4-compatible), minus Teredo and the other 2001::/23 blocks, documentation 2001:db8::/32 and
  3fff::/20, and 6to4 2002::/16. IPv4-mapped addresses are judged by the IPv4 address inside. This is the web
  server's list (`web/server/src/web/ip.ts`); both test suites read `web/server/test/address-cases.json`.
- A name is resolved once, and **every** address it resolves to must be public (one private address is enough to
  refuse). The connection goes to those checked addresses, and each socket is checked again right before it
  connects (Go's `net.Dialer.Control`), so a DNS answer that changes (DNS rebinding) can't reach a private address.
- Every redirect is checked again the same way, at most 5.
- One deadline for everything; the body cap counts decompressed bytes, so a small gzip can't inflate past it.
- No proxy from the environment (`HTTP_PROXY` and friends are ignored), no cookies, an honest
  `User-Agent: Mozilla/5.0 (compatible; HIC-Reader/1.0; self-hosted chat assistant, opens pages for a person)`.
- Logs (node and fetcher): method, host, status, size and time per fetch; never the path, query or body (they can
  hold search terms or keys).

**Proxy-only nodes** (`engine.adapter: "none"`): `/v1/models` is an empty list, chat answers
`404 no_engine`, engine start/stop/restart answer `409 no_engine`, info, load and stats work (engine state `none`,
watchdog not active: there is no engine to protect), and `/healthz` is up when the fetcher answers.

**Privacy.** Websites see the proxy node's address (for a home node: the home connection). Fine while the platform
has one user; limit the `web` permission to the owner's account before there are others.
