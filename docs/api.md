# The API for other programs

Apps and scripts can use the models here through an API that works like OpenAI's: give them the address, a key and the
name of a model.

- **Address:** the web app's own, with `/v1`: `https://YOUR-SERVER/v1`. **Settings > API keys** shows it.
- **Key:** make one in **Settings > API keys**. It's shown once.
- **Model:** `default` is always the one the chats use. `GET /v1/models` lists all.

## Contents

1. [Examples](#1-examples)
2. [Keys](#2-keys)
3. [Models](#3-models)
4. [Chat completions](#4-chat-completions)
5. [Waiting](#5-waiting)
6. [Errors](#6-errors)
7. [Limits](#7-limits)
8. [What isn't here](#8-what-isnt-here)
9. [Coding agents: pi and opencode](#9-coding-agents-pi-and-opencode)
10. [Sending only what's new](#10-sending-only-whats-new)
11. [Artifacts](#11-artifacts)
12. [Notifications](#12-notifications)

## 1. Examples

For pi and opencode there is a script that sets them up: see [Coding agents](#9-coding-agents-pi-and-opencode).

**curl**

```sh
curl https://YOUR-SERVER/v1/chat/completions \
  -H "Authorization: Bearer YOUR_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model": "default", "messages": [{"role": "user", "content": "Hello!"}]}'
```

With `"stream": true` in the body and `curl -N` the answer comes as it's written.

**Python**, with the official `openai` package:

```python
from openai import OpenAI

client = OpenAI(base_url="https://YOUR-SERVER/v1", api_key="YOUR_KEY")

stream = client.chat.completions.create(
    model="default",
    messages=[{"role": "user", "content": "Hello!"}],
    stream=True,
)
for chunk in stream:
    if chunk.choices:
        print(chunk.choices[0].delta.content or "", end="", flush=True)
```

**JavaScript**, with the official `openai` package:

```js
import OpenAI from "openai";

const client = new OpenAI({ baseURL: "https://YOUR-SERVER/v1", apiKey: process.env.API_KEY });
const answer = await client.chat.completions.create({
  model: "default",
  messages: [{ role: "user", content: "Hello!" }],
  reasoning_effort: "low",
});
console.log(answer.choices[0].message.content);
```

## 2. Keys

- Send the key in a header: `Authorization: Bearer YOUR_KEY`. Never in the URL.
- A key looks like `sk-inf-` and 43 letters and digits. The server only keeps a hash of it, so a lost key can't be looked
  up: delete it and make another. Everyone can have 20.
- What it uses counts for its owner, under the key's name, in **Settings > Usage**. Renaming a key changes the name there at
  once; what a deleted key has used stays.
- **It stops working at once** (running answers too) when it's deleted, when an admin switches it off, and when the account
  is disabled or removed, or has a temporary password that hasn't been replaced yet. Changing one's password doesn't touch the keys.
- A key only opens `/v1`: nobody can read chats, change settings or make more keys with it. It does open its owner's
  [artifacts](#11-artifacts): they can be read, added and updated with it, but not deleted. Signing in on the web page, in
  turn, doesn't open `/v1`.

## 3. Models

`GET /v1/models` lists them, `GET /v1/models/{id}` gives one. Besides OpenAI's four fields:

| Field | Meaning |
|---|---|
| `name` | what the model is called here |
| `available` | a node can write with it right now |
| `context_length` | tokens, prompt and answer together |
| `images`, `tools` | whether it takes them |
| `reasoning_efforts`, `default_reasoning_effort` | how much it can think |

A model stays in the list while its node is off or loading.

**`default`** comes first in the list. It stands for the model an admin chose in **Settings > Models**, "Model for replies" (or the
one that is picked automatically), and each request goes to the one of that moment. So nothing has to be changed in programs when
the model here changes. `stands_for` says which one it is now, and the other fields are that model's. To stay with one model
whatever happens, use its own id.

**Its id** is made from the name an admin gave it in **Settings > Models**, as many programs show nothing but the id: "Nemochonk Nano"
is `nemochonk-nano`. A model without a name, or with one that would give the id of another model, has the id its node gives it.
That one always works in requests, and so does an id from an earlier name, until another model gets that name. An answer names
the model as the request did.

## 4. Chat completions

`POST /v1/chat/completions`, in OpenAI's format, streaming or not. Programs get the bare model: no system prompt, web
search, files or widgets of ours.

**Used**

| Field | Notes |
|---|---|
| `model`, `messages` | roles `system`, `developer`, `user`, `assistant`, `tool`; `content` a text or `text` and `image_url` parts; `tool_calls` and `reasoning_content` in assistant messages |
| `stream`, `stream_options.include_usage` | usage comes in a last chunk, only when asked for |
| `max_completion_tokens`, `max_tokens` | **thinking and answer together**. Without either: 65,536 (or the model's context, if that is less) |
| `temperature`, `top_p`, `seed`, `stop` | as with OpenAI; `stop` up to 4 texts. Best left out: each model has the values its makers recommend |
| `min_p`, `top_k` | not OpenAI's; in the Python client through `extra_body` |
| `tools`, `tool_choice` | functions |
| `reasoning_effort` | `none`, `minimal` (thinks only a little, up to a limit), `low`, `medium`, `high`, `xhigh` (or `max`); one the model doesn't have becomes the nearest, so without a `minimal` it's `low`. `reasoning_efforts` says which it has. Also `reasoning.effort`, `reasoning.enabled`, `chat_template_kwargs.reasoning_effort`, `chat_template_kwargs.enable_thinking` and `enable_thinking`, for programs that use those |
| `response_format` | passed on to the engine. The current one only does `{"type": "text"}` and refuses the others |
| `thread` | not OpenAI's: [Sending only what's new](#10-sending-only-whats-new) |

**Images** have to be in the request itself, as `data:image/png;base64,…` (or JPEG, GIF, BMP), in user messages. Links
aren't opened. More: [node-api.md, Images](node-api.md#images).

**Refused** with `400`, because the answer wouldn't be what was asked for: `n` other than 1, `logprobs`, `top_logprobs`, audio
(`audio`, `modalities`), the old `functions` and `function_call`, `web_search_options`, tools that aren't functions, and values
out of range.

**Ignored**, like any field that isn't known here: `frequency_penalty`, `presence_penalty`, `logit_bias`, `parallel_tool_calls`,
`user`, `metadata`, `store`, `service_tier`, `prediction`, `verbosity`, a message's `name`, a function's `strict`, an image's `detail`.

**The answer** has OpenAI's fields. The model's thinking, if any, is in `reasoning_content` (in `message`, or in a chunk's
`delta`), a field OpenAI doesn't have. `usage.prompt_tokens_details.cached_tokens` says how much of the prompt the model still knew.

## 5. Waiting

Programs and chats share the same nodes and take turns: a long answer is written in slices, and after each one it's
someone else's turn. To the program that is only a pause. Streamed text comes at a steady speed meanwhile,
a few seconds behind, and tool calls and the end come at once. To get text as soon as it's written, turn off Settings, General, "Even pace
for API keys".

- **Prefer streams** (`"stream": true`), above all for long answers: over the internet, connections on which nothing comes for a
  minute or two are often cut.
- **Streams** begin at once. While nothing is written, they send a comment (`: keep-alive`) every 5 seconds, which clients
  pass over, so that nothing on the way takes the connection for dead.
- **Answers in one piece** come when they're finished. After a minute of waiting the server sends status `200` and a newline,
  and another newline every 20 seconds, so that nothing on the way (Cloudflare: after about two minutes) ends the connection.
  JSON may begin with newlines, so clients don't notice. This server never ends such a connection, but the client may: the
  official ones give up after 10 minutes and then ask again, twice. Use a stream, or raise the client's `timeout`.
- When the program closes the connection, the writing stops.

## 6. Errors

```json
{"error": {"message": "temperature must be a number from 0 to 2.", "type": "invalid_request_error", "param": "temperature", "code": "invalid_value"}}
```

| Status | `code` | When |
|---|---|---|
| 400 | `invalid_json`, `invalid_value`, `missing_required_parameter`, `unsupported_parameter`, … | something in the request; `param` says which field |
| 400 | `context_length_exceeded` | prompt and answer don't fit into the model's context |
| 401 | `missing_api_key`, `invalid_api_key` | no key, or one that doesn't work (the message says why) |
| 403 | `https_required` | the request came over plain `http://`: use `https://`, and replace the key it was sent with |
| 404 | `model_not_found`, `unknown_url`, `not_found` | `not_found`: no such artifact, or no such version of it |
| 400 | `invalid_encoding` | the body isn't what `Content-Encoding` says |
| 405 | `method_not_allowed` | |
| 409 | `thread_unknown` | only with `thread.base`: send all messages ([Sending only what's new](#10-sending-only-whats-new)) |
| 409 | `newer_version` | only for [artifacts](#11-artifacts): it was changed meanwhile |
| 413 | `payload_too_large`, `too_large` | over 32 MiB; an artifact over its limits |
| 415 | `unsupported_media_type`, `unsupported_encoding` | not `Content-Type: application/json`; packed in a way that isn't known here |
| 421 | `unknown_host` | the server was reached under a name it doesn't know (`allowed_hosts` in its config) |
| 429 | `too_many_requests`, `too_much_at_once` | see [Limits](#7-limits) |
| 429 | `too_many_wrong_keys` | many tries with keys that don't work; working keys aren't held up |
| 429 | `busy` | the node is full with others' requests, for 10 minutes already |
| 502 | `engine_error`, `cut_off` | the engine failed, or the answer broke off |
| 503 | `model_unavailable`, `model_loading`, `busy` | no node can write with this model now, or the server has too many large requests |
| 503 | `server_restarting` | the server stops in a moment and is back soon, most often after an update. Also as the last event of a stream that it had to end for that |
| 504 | `timeout` | the answer took longer than the node allows |

- `429` and `503` come with `Retry-After` in seconds. The official clients wait and try again by themselves.
- When something goes wrong after a stream has begun, it ends with `data: {"error": {…}}` and without `[DONE]`. The official
  clients turn that into an exception.
- The same for an answer in one piece that has begun to send newlines ([Waiting](#5-waiting)): its status can't change any more,
  so the connection breaks off without an answer, which clients report as a connection error. Up to then errors have their
  proper status.
- Each answer has an `X-Request-Id`.

## 7. Limits

- 10 requests at the same time with one key and 20 over all keys of one person, waiting ones included.
- 32 MiB for one request, unpacked, with images and the earlier messages of its conversation; 64 MiB for all of one person's running requests, 96 MiB for everyone's.
- 5,000 messages (earlier ones included) and 512 tools in one request.
- No limits on tokens.

## 8. What isn't here

- Other endpoints of OpenAI's: `/v1/responses`, `/v1/completions`, embeddings, files, …
- **Web pages of other sites can't use the API from the browser:** there are no CORS headers, so browsers block that. A key
  in a web page would be readable by its visitors anyway. Programs, scripts, servers and desktop apps aren't affected.
- Prompts and answers aren't stored or logged. Kept are the numbers: when, which key, which model, how many tokens, how long.
  The node that writes keeps a conversation in its memory for about 10 minutes after its last request, so that it needn't be
  sent there again. It can also save what it has read on its disk, so that a long conversation goes on without being read again.
  That is deleted within a day after the conversation was last used, and within about a minute when its API key is deleted.

## 9. Coding agents: pi and opencode

A script adds the models here to [pi](https://pi.dev) or [opencode](https://opencode.ai) (versions 1 and 2), updates that later, and
takes it out again. It asks for a key, shows which models there are with their context, and asks which of the two to set up and
which model to begin with. For pi it asks two things more:

- **Follow pi from HIC?** Yes installs the package `hic-core`, which adds `/remote-control` to pi: it shows a session on the Code page. HIC sees
  nothing of a session before you type it. [remote-sessions.md](remote-sessions.md) says how it works. Then it asks **which extras** you want. All are chosen at first, and
  each is a small package of its own beside `hic-core`:

  | Extra | Package | |
  |---|---|---|
  | Background commands | `hic-background-tasks` | [long commands go on](background-commands.md) while pi does something else, and monitors |
  | Subagents | `hic-subagents` | [agents that pi gives work to](subagents.md), also in [workflows](workflows.md) |
  | Scheduled jobs | `hic-cron` | pi [checks something](scheduled-jobs.md) at set times or every few minutes. Needs Subagents |
  | To-do list | `hic-todos` | pi keeps [one](remote-sessions.md#to-do-list) for longer work, and you see it |
  | Artifacts | `hic-artifacts` | pi publishes files to your [artifacts](artifacts.md) when you ask |
  | Notifications | `hic-notify` | pi can [notify](notifications.md) your phone and computers |

- **Let pi search the web?** Yes installs [pi-web-access](https://github.com/nicobailon/pi-web-access) 0.49.0. It isn't ours and runs with
  your rights. Searches go to Exa, and a web page can contain text that tries to steer pi. The script gives it settings that keep
  it to searching and reading. It's only offered where pi installs with npm, and when it isn't there yet.

| Computer | Command |
|---|---|
| macOS, Linux | `curl -fsSL https://YOUR-SERVER/connect.sh \| bash` |
| Windows, in PowerShell | `irm https://YOUR-SERVER/connect.ps1 \| iex` |

**Settings > API keys** has the command with the right address, and a link to read the script first. It needs nothing but
bash and curl, or PowerShell 5.1 or newer.

In both agents the server goes by its host name, here `YOUR-SERVER`, so a model is `YOUR-SERVER/MODEL`. Two servers can be set
up side by side. (Without the port. An IPv6 address has `-` for `:`, and a name without a dot gets `-server` behind it.)

**What it writes.** Only these files, and in them only what is ours. A file that was there before gets a copy beside it,
named like `models.json.backup-20261223-101500`. A file with comments, or one that can't be written to, is left alone, and
the script shows what to add.

| | File | What |
|---|---|---|
| pi | `~/.pi/agent/auth.json` | the key, as `YOUR-SERVER` |
| | `~/.pi/agent/models.json` | the models, as `YOUR-SERVER` under `providers` |
| | `~/.pi/agent/settings.json` | `defaultProvider` and `defaultModel`, only when asked for, and `hic-core` with its extras in `packages` |
| | `~/.pi/agent/hic-core/` | the package, from [`/connect-pi.txt`](https://YOUR-SERVER/connect-pi.txt), and in `hic.json` this address and your answers |
| | `~/.pi/agent/hic/state.json` | what the package itself keeps: its id of the computer, which sessions have remote control, a few switches |
| | `~/.pi/agent/hic-subagents/` and so on | the extras, a folder for each. They need `hic-core` beside them, in the same version |
| | `~/.pi/agent/web-search.json` | the settings of pi-web-access, if the script installed it and there were none |
| opencode | `~/.local/share/opencode/YOUR-SERVER.key` | the key, readable only by you |
| | `~/.config/opencode/opencode.json` (or `.jsonc`) | the models, as `YOUR-SERVER` under `provider`; `model`, only when asked for |

On Windows `~` is your user folder. `PI_CODING_AGENT_DIR` and `XDG_CONFIG_HOME` are followed.

**Run it again,** and it offers three things: **Update** keeps your key and your answers, **Change** asks everything again, and
**Remove** takes it out.

- It finds what it set up before. It uses the key that is there, without asking, and says which one by its last 4 characters.
  If the two agents have different keys, both get the first one that works. The agents that were set up are picked already.
- It only asks for a key when there is none, or when the one that is there was deleted or switched off.
- To put in another key although the old one works, set `NEW_KEY=1`: `curl -fsSL https://YOUR-SERVER/connect.sh | NEW_KEY=1 bash`,
  or in PowerShell `$env:NEW_KEY=1; irm https://YOUR-SERVER/connect.ps1 | iex` (it holds until the window is closed).
- An update brings the package too, and exactly the extras that you have; add or remove some with Change, or remove one with `pi remove ~/.pi/agent/hic-todos`, for example. Before 1.22.0
  everything was one package: then you get all extras. If you had said no to it, or took it out with `pi remove`, it asks again, with no selected.
- **Default model** comes first among the models, and is the one suggested. It follows the server: when an admin chooses another
  model for everyone, pi and opencode use it too. Its context, pictures and thinking levels follow in pi by themselves, in
  opencode at the next update.
- The model an agent begins with stays, unless you choose another with Change. If it was one from here that isn't available any more, the
  script says so and suggests one that is.
- **pi keeps its models up to date by itself** since 1.32.0: when it starts and every 3 minutes while it works, `hic-core` asks for
  `/v1/setup/pi` and puts new models, names, contexts, thinking levels and prices into our entry in `models.json`, and into the
  model in use. Only `models` there is touched: `modelOverrides` stays and counts more. A model that `settings.json` names stays
  in the list, also when it has another id now. Nothing is written when there is a comment between the models.
- It says what changed, for example `context 204,800 → 307,200`, and replaces only its own entries. When nothing changed it
  writes nothing. A pi that is open takes the new things over with `/reload`.
- A key from before is only sent to the server it was for: the same host and port.
- **Setups from before the host name** have `inference-v1` in its place. They get the new name: the entry itself, the default
  models and whatever else in these files refers to it (`enabledModels`, `modelThinkingLevels` and `compaction.modelOverrides`
  in pi, `small_model`, the models of agents, modes and commands, and the lists of providers in opencode). The key stays, and
  `inference-v1.key` is removed. One that was made for an older address of the server moves to this one, and the script asks
  for a key. Saved sessions aren't touched: choose the model again when you continue one.
- **A model whose [id](#3-models) has changed** gets the new one in all these places too, for example
  `model renamed: nemochonk-nano-95b-a7b_mxfp4 → nemochonk-nano`. Without an update the old id goes on working. A pi session from
  before says that it can't restore the model, and goes on with the one pi begins with.
- **Prices** that an admin has set for a model are in both agents' settings, so they show what an answer would cost.

**To remove it,** run the same command and choose Remove, or go straight there with `REMOVE=1`:

| Computer | Command |
|---|---|
| macOS, Linux | `curl -fsSL https://YOUR-SERVER/connect.sh \| REMOVE=1 bash` |
| Windows, in PowerShell | `$env:REMOVE=1; irm https://YOUR-SERVER/connect.ps1 \| iex` |

It first shows what would go, and asks once: the models, the key, the package with its extras, the first and small model if they're from here, and
the script's older copies that have a key in them. All else in the files stays as it is, to the last space, and so do your sessions.
In a file with comments it changes nothing and says what to take out. It needs no key and no models. pi-web-access stays, with the
line that removes it. Then delete the key in **Settings > API keys**: until then it goes on working.

Only for pi, `/hic remove` there does the same, also when this server can't be reached.

**What the script gets from the server**, with the key (`/connect-pi.txt` is for anyone), for those who would rather do it themselves:

| Address | Answer |
|---|---|
| `GET /v1/setup/models` | a line for each model: its id, a tab, its name. With `?details=1` three more columns: its context and the longest answer an agent is set to, in tokens, and `pictures` if it reads them, else `text`. With `&ids=1` also its other ids, a column each |
| `GET /v1/setup/pi` | what to put in `models.json`. With `?also=ID`, as often as needed, also the model that had this id before |
| `GET /v1/setup/pi/default?default=MODEL` | what to put in `settings.json` |
| `GET /v1/setup/opencode` | what to put in `opencode.json`; with `?default=MODEL` also the default |

With `?provider=host` the last three have the server under its host name, as the scripts write it; without, as `inference-v1`.

## 10. Sending only what's new

A client in OpenAI's format sends the whole conversation with each request, and an agent does so at every step. With many
pictures that is megabytes each time. **Nothing has to be done about it:** from the server on only what's new travels. But a
program can save the way to the server too, by sending only the messages the server doesn't have, and by packing its requests.

### Only the new messages

```sh
# 1. Everything, with "thread": {}
curl -i https://YOUR-SERVER/v1/chat/completions -H "Authorization: Bearer YOUR_KEY" -H "Content-Type: application/json" \
  -d '{"model": "MODEL", "thread": {}, "messages": [{"role":"user","content":"Hello!"}]}'
# HTTP/2 200
# x-thread: f68f0793d491433c8899930ba475607e4a477aceeca3857ed514e2d510fe8f2d

# 2. From then on: the name from X-Thread as "base", the answer, and what's new
curl -i … -d '{"model": "MODEL", "thread": {"base": "f68f0793…"}, "messages": [{"role":"assistant","content":"Hi!"}, {"role":"user","content":"Tell me more."}]}'
```

| | |
|---|---|
| `thread` missing | an ordinary request |
| `"thread": {}` | `messages` are the whole conversation; please remember it |
| `"thread": {"base": NAME}` | `messages` go after the conversation NAME. They may be empty: the same once more |
| header `X-Thread` in the answer | the name of the conversation up to the last message of this request. **Without it, it isn't remembered:** send everything next time |
| `409` `thread_unknown` | the server doesn't have NAME, or not any more. Nothing was written. Send everything |

All other fields come with every request as ever: `model`, `tools`, `reasoning_effort`, … The answer isn't part of what is
remembered: the program sends it back as an assistant message in front of the new ones, as it would anyway.

**Names** are hashes that the program can compute itself. `name₀` is the SHA-256 of the text `inference-thread-v1`; `nameᵢ` is the
SHA-256 of the 32 bytes of `nameᵢ₋₁` followed by message *i*: **the bytes of its JSON object exactly as they are sent**, in UTF-8,
from `{` to `}`, without what stands between the messages. Written as 64 lower-case hex digits.

```js
import { createHash } from "node:crypto";
const sha = (...parts) => parts.reduce((h, p) => h.update(p), createHash("sha256")).digest();
let name = sha("inference-thread-v1");
for (const m of messages) name = sha(name, JSON.stringify(m)); // and the same text has to be in the request
name.toString("hex");
```

Nothing is normalised, so that two programs can't disagree about it: another order of the keys, a space or `\u00e9` for `é` make another
name, and then the server doesn't know it. [`thread-cases.json`](../web/server/test/thread-cases.json) has examples to test
with. A simple program can also do without computing: it uses the last `X-Thread`, as long as it only adds messages.

**What a program has to do**

1. Turn each message into JSON once, and compute the names of all beginnings of the conversation.
2. Find the longest beginning whose name the server has given it in an `X-Thread`. That is the `base`; send the messages after
   it. There is none: send all, with `"thread": {}`. This way a message written anew, a branch and a retry work by themselves: they
   have an earlier beginning in common.
3. Keep `X-Thread` when it equals the name the program has for the conversation. (If it never does, the program computes it
   otherwise than the server: leave `thread` out.) Every beginning of a remembered conversation can be a `base`, too.
4. At `thread_unknown`: forget that name and send everything, **once**. If that fails, it's an ordinary error.
   - It is a `409` when the server knows at once.
   - In a stream that had to wait for its turn it comes **as the first event** (`data: {"error": {… "code": "thread_unknown"}}`, before any
     chunk): the status was sent before.
   - An answer in one piece that has waited for more than a minute can only break off ([Waiting](#5-waiting)). Use streams.
   - The official OpenAI clients try a `409` again by themselves, with the same body. Handle it below them, in their `fetch`.

The pi package (`remote/pi/`) does it for pi. For other programs, [`thread-client.ts`](../web/server/test/thread-client.ts) does all of this in a `fetch` for the official client, with nothing but Node's own modules:
`new OpenAI({ …, fetch: onlyWhatsNew() })`.

**Good to know**

- The server remembers for about 10 minutes after a conversation's last request, in memory only, and with limited room: any name
  can be gone at any time. Nothing is lost by it but the time to send everything.
- The node remembers in the same way, for the web app too: every conversation, incognito chats as well, stays in the node's memory for up
  to about 10 minutes after its last use. Deleting a chat doesn't take it out sooner.
- Names belong to the person, not to the key: another key of the same person can go on. For anyone else a name is
  as unknown as one that never was. What else stands in `thread` is ignored.
- The [limits](#7-limits) are on the whole conversation, however it was sent, and `usage` counts all of it.
- A server that doesn't know `thread` ignores it and sends no `X-Thread`. So a program needs no other check: without the header
  it never sends a `base`.

### Packed requests

A request body may be packed: `Content-Encoding: gzip` or `zstd` (one of them, once). Text gets three to five times smaller, a
picture in base64 a quarter. The 32 MiB are counted unpacked.

Every answer under `/v1` says so in a header, `Accept-Encoding: gzip, zstd`. Send the first request unpacked, and pack when that
header has been seen: a server that can't unpack answers with an error.

## 11. Artifacts

The texts that the key's owner keeps in the web app: [artifacts.md](artifacts.md). Programs can list, read, add and update them.
Deleting, and going back to an older version, is done on the page. This part isn't OpenAI's.

| Address | What |
|---|---|
| `GET /v1/artifacts` | all, the last changed first; `?q=WORDS` only those with these words in the title, the name or the text |
| `GET /v1/artifacts/ID` | one, with its text (`content`) and all `versions`; `?version=N` gives the text of an older one, and `content_version` says which it is |
| `POST /v1/artifacts` | a new one; the answer is `201` |
| `POST /v1/artifacts/ID` | its next version |

```sh
curl https://YOUR-SERVER/v1/artifacts -H "Authorization: Bearer YOUR_KEY" -H "Content-Type: application/json" \
  -d '{"name": "report.md", "title": "Weekly report", "content": "# Week 51\n…"}'
# {"object": "artifact", "id": "art…", "version": 1, …}

curl https://YOUR-SERVER/v1/artifacts/art… -H "Authorization: Bearer YOUR_KEY" -H "Content-Type: application/json" \
  -d '{"base_version": 1, "content": "# Week 52\n…", "note": "The new week"}'
```

| Field sent | |
|---|---|
| `content` | the whole text, always needed |
| `name` | a file name with an ending, which says what it is: `plan.md`, `page.html`. Needed for a new one |
| `title` | its name for people. Without it: the file name |
| `note` | what changed, in a few words |
| `base_version` | needed for an update: the version that yours was made from |
| `session` | for the pi package: `{"id", "name", "folder", "device": {"id", "name"}}`, the session it comes from |

**Answers** have `id`, `title`, `name`, `version`, `created_at`, `updated_at` (seconds), `note`, `size` (bytes), `lines` and `source`:
`{"kind": "key", "name": …}`, `{"kind": "session", "computer", "name", "folder"}`, `{"kind": "chat"}` or `{"kind": "hand"}`. Which
chat it was isn't said.

- **Somebody changed it meanwhile:** `409` `newer_version`, with the newest state in `artifact` beside `error`. Get its text, make the change there, and
  send that with the new `base_version`.
- The same text again makes no version: the answer has `"unchanged": true`.
- 2 MB for a text, 500 artifacts, 256 MB for a person's artifacts with their old versions. An artifact keeps its newest 200 versions.
- 60 requests at once, then 2 a second.

## 12. Notifications

`POST /v1/notifications` with `{"message": "The backup is done"}` sends one to the devices where the key's owner turned them on, and `GET /v1/notifications` says whether it
would go out now: [notifications.md](notifications.md#for-pi-and-other-programs-with-a-key). This part isn't OpenAI's either.
