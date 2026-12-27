# What an engine needs

An engine is the program that runs the model on the graphics card. This page lists what it has to be able to do so that
everything in HIC works, and what is lost when it can't do one of these things.

The node talks to its engine through an **adapter** ([`adapter.go`](../node/internal/engine/adapter.go)), so an engine
doesn't have to use the requests shown here: an adapter can translate. But an adapter can't add an ability the engine doesn't
have. There are two adapters today, for Strata NemoChonk and
for Pyroclast (a fork that speaks the same requests); the examples are what they send and read.

## At a glance

| | The engine has to | Without it |
|---|---|---|
| **Must have** | [Run as a program the node starts and stops](#run-under-the-node) | no node |
| | [Answer chats as a stream, and stop when nobody listens](#chat) | no chat |
| | [Keep to its memory](#memory-heat-and-disk) | the watchdog stops it |
| **Taking turns** | [Pause a reply and go on with it exactly](#taking-turns) | a long reply keeps its slot until it's done, and the others wait |
| | [Put conversations away and fetch them quickly](#putting-conversations-away) | each turn reads the whole conversation again |
| **Several at once** | [Have several slots, and keep writing while it reads](#several-at-once) | one reply at a time, or replies that stop while someone sends a long text |
| | [Have slots of different sizes](#slots-of-different-sizes) | all slots have the same size, so long conversations cost more memory |
| **Deleting** | [Forget a conversation completely](#forgetting-a-conversation) | what a deleted chat left behind stays on the node until it's pushed out |
| **Model** | [Separate thinking from the answer](#thinking), with levels | no effort setting, or thinking mixed into the answer |
| | [Write tool calls](#tool-calls) | no web search, Python, files, maps or agents |
| | [Read pictures](#pictures) | no pictures |
| **Figures** | [Say how far it is and what it used](#figures) | gaps in the figures, and no speeds |

**Nothing is needed from the engine for these**, since the node or the web app does them: remembering a conversation so that
only new messages are sent (`thread`), the queue in front of the slots, who is next, keep-alives, choosing the nearest thinking
level, keys, temperatures, electricity, the watchdog, saving settings and going back to the last good ones.

## Run under the node

- It is one program with fixed arguments and environment. The node starts it without a shell.
- It listens on `127.0.0.1`, on the port it's given, and needs no internet.
- It says when it's ready. With Strata, `GET /health` answers `200` and `{"status": "ok"}`; anything else means "not yet". The
  node asks twice a second and gives up after `engine.start_timeout_s` (600).
- It ends when it gets SIGTERM, within `engine.stop_timeout_s` (15), and saves first what it wants to keep. After that it's
  killed. It must also survive being killed at any moment: a damaged file is dropped at the next start, never used.
- With settings it can't run with, it exits instead of hanging. The node then goes back to the last settings that worked.
- Its output goes into the node's log, which admins can read. **No text of a conversation may be in it**, nor its id.
- Good to have: `--version`, which prints and exits without touching the card.

## Chat

One request per reply, `POST /v1/chat/completions`, always with `"stream": true`: the node also streams for callers that don't.

```json
{"model": "…", "stream": true, "messages": […], "max_completion_tokens": 16384,
 "temperature": 1.0, "top_p": 1.0, "min_p": 0.005, "top_k": 0, "seed": 7, "stop": ["…"],
 "tools": […], "tool_choice": "auto", "response_format": {"type": "text"}, "reasoning_effort": "high",
 "pause_after": 2048, "keep": {"id": "…"}, "say_waiting": true}
```

- **Fields** are left out when they aren't set. `max_completion_tokens` counts thinking and answer together. `keep` is only sent
  to an engine that can forget, `say_waiting` only with slots of different sizes.
- **Roles**: `system`, `developer`, `user`, `assistant`, `tool`. An assistant message can have `reasoning_content` and
  `tool_calls`.
- **The stream**: `data:` lines with `choices[0].delta` holding `reasoning_content`, `content` or `tool_calls`, sent as they are
  written. A character that takes several tokens comes when it's whole. Then a chunk with `finish_reason` (`stop`, `length`,
  `tool_calls` or `paused`), `usage` and `timings` in that chunk or a later one, and `data: [DONE]`.
- **The beginning it knows isn't read again.** Each turn and each tool call sends the whole conversation; only what is new may
  cost time. This matters more than any other speed.
- **When the connection closes, it stops** and gives the slot back: while writing at once, while reading soon. (Strata notices
  only at its next write, so a long text is read to the end first.)
- **Errors**: an HTTP status before the stream has begun, or `data: {"error": {"message", "type", "code"}}` in it. The adapter
  has to be able to tell a prompt that is too long, a request that is wrong and a failure of the engine apart.

## Taking turns

When more replies are wanted than there are slots, they take turns. The web app decides whose turn it is; the engine only has to
stop at the right place and go on later.

1. The web app sends every request with `pause_after`, 2,048 tokens by default (`slice_tokens`; an admin can change it).
2. After that many tokens the engine ends the stream with `"finish_reason": "paused"` and a `"resume_id"`.
3. If nobody waits, the web app goes on at once. If someone does, the slot is theirs first.
4. `{"resume_id": "…", "stream": true, "pause_after": 2048}` goes on. A new pause gives a new id.

What the engine must do for this:

- **Go on with the very next token.** The parts joined are the reply it would have written in one go. So it keeps the state of
  the sampler and its random numbers, the tokens written so far, how many are left of `max_completion_tokens`, whether it's inside
  thinking or a tool call, half a character, and the start of a possible stop sequence. A tool call goes on with the same `index`,
  without `id` and `name`.
- **Pause close to the wanted place.** A few tokens more are fine, for engines that write several in one step. Fewer only if
  its slot is full and a larger one is needed.
- **Free the slot when it pauses**, but leave the conversation in it as long as nobody needs the place, so that going on at once
  costs nothing.
- **Go on in any slot**, not only in the one it had.
- **Keep the paused reply** for as long as others may take (Strata: an hour, at most 64 replies). It may be lost in a restart. An
  id works once; an unknown one gives the error code `resume_not_found`.
- **Free it on request**: `DELETE /v1/chat/completions/{resume_id}`, `200` when it did, `404` when it has none.
- **If there's no room for one more paused reply, write on** instead of failing.

An engine that can't pause has to ignore `pause_after`. Then everything still works, one whole reply after the other.

### Putting conversations away

Turns are only worth it if the change is quick. A slice of 2,048 tokens takes 40 seconds at 50 tokens a second. Fetching a
conversation in 1 second is hardly noticed; reading 100,000 tokens again at 2,000 a second takes 50 seconds, longer than the slice
itself.

- When a slot goes to someone else, its conversation is saved: on the SSD, or in RAM if there's plenty. For every model this is the
  KV cache; models with a running state (such as Mamba layers) also need that state at the same token.
- Fetching it takes about a second at most, also for the longest conversations.
- What is saved is used **exactly as it was**, or not at all. It belongs to one build, one model and one set of settings; anything
  else is not used.
- Points on the way are saved as well, every few thousand tokens. A chat that is changed further up, or branched, then only reads
  from there. With a running state this is needed, as it can't be wound back.
- It has a folder, a limit for its size, and an amount of free disk it always leaves. That amount must be above the watchdog's
  limit (`watchdog.min_disk_gib`), or the watchdog stops the engine. When it's full, the oldest go first.
- It outlives a restart of the engine, so that chats go on quickly afterwards.
- No text and no ids of conversations in the names of files, and the folder is readable by the engine's user only.

## Several at once

- **Several slots**, each with its own conversation, that write at the same time. The node never sends more requests than there are
  slots, except with slots of different sizes, where some may wait inside the engine.
- **Written together**: one pass over the model for all of them gives far more tokens in total than one after the other.
- **Reading doesn't stop writing.** While a long text is read, the other replies go on, slower but without long gaps: the text is
  read in pieces, with writing in between.
- **A short question isn't held up by a long text** that began to be read before it.
- **The one doesn't change the other**: no reply sees anything of another conversation.

### Slots of different sizes

Two slots of 64k and two of 448k need much less memory than four of 448k, and nearly all chats fit in the small ones. For that the
engine has to:

- put a request into the slot that still holds its conversation, or else into the smallest free one with room for it;
- move a conversation that outgrows its slot to a larger one, between two requests or in the middle of a reply (it may pause
  earlier for that);
- let a request that needs a large slot wait without holding up those that fit in a small one;
- say that it waits, at the start and every few seconds: `{"queued": true, "slots": 2, "waiting": 1}` (slots that are large enough,
  requests waiting for them), and `{"queued": false}` when it goes on. The web app then gives the turn to someone else.

### Slots that share their room

The other way: every slot takes a conversation of any length, and all of them share one room. Then it's nearly always enough for
four, but not for four very long ones. The engine has to:

- say how much they can have together, `context_room` in `/health`: the web app counts, and lets those take turns that don't fit
  together;
- keep room for what a reply may write until it pauses (`pause_after`) before it takes the next request, and let that one wait if
  there isn't enough: the count from outside is only an estimate until a text was read;
- put away the conversations of free slots when the room is needed, to disk rather than to RAM: a long one is gigabytes.

## Forgetting a conversation

Deleting a chat deletes it on the nodes too. Requests carry a name for their conversation, `"keep": {"id": "…"}`; the engine
gets only a hash. `DELETE /v1/conversations/{id}` then has to do all of this:

- end its requests, running or waiting, and refuse later ones with the error code `conversation_deleted`;
- drop its paused replies;
- remove what was saved of it on disk, for good, also after a power cut;
- overwrite what is left of it in RAM and on the card, in free slots and in copies too;
- keep what another conversation still needs, such as a system prompt that both begin with. It goes with the last of them;
- answer `200` only when all of this is done, in less than 27 seconds, and also when it never knew the id. Anything else means "ask
  again", and the web app does until it works.

`/health` says `"forget": true` when it can. Saved files must know whose they are, so an engine that can forget removes files
it can't assign when it starts.

## Thinking

- Thinking comes as `reasoning_content`, never in `content`.
- The level is set for each request, in `reasoning_effort`. The words are the model's own: `thinking_levels` in the node's
  configuration translates (`"xhigh": "max"`).
- `none` really turns thinking off, for models that can. Titles and other short work use it.
- **A budget** (good to have) limits the thinking of one request, and notes tell the model how much of it is used:
  `"reasoning_budget_tokens": 1024, "reasoning_notes": [{"at": 0, "text": "…"}, {"at": 922, "text": "…"}, {"at": 1024, "text": "…"}]`.
  - `at` counts tokens of thinking, ascending. The engine writes the text into the thinking there, as if the model had
    written it: at the end of a line, or after a few tokens at the latest. It's streamed as `reasoning_content` like the rest.
  - The note at the budget is the closing sentence: after it the thinking ends and the answer or tool call begins. Without one,
    thinking just ends there. Thinking that ends sooner gets no more notes.
  - It works together with `pause_after`, tools and guessing ahead. The fields are only sent for a level that has a budget in
    [the node's configuration](node-api.md#levels-with-a-budget). An engine without them is fine, but its adapter has to refuse
    that setting, or a limit would be promised that isn't there.
- Earlier thinking in the messages is put into the prompt the way the model was trained for.

## Tool calls

- The model's own form of tool calls is turned into OpenAI's: `index`, `id`, `type`, and `function` with `name` and `arguments`.
  Several calls in one reply are possible.
- **They come while they're written**, the name first, then the arguments in pieces. The chat shows code and files growing that way.
  An engine that sends a call only when it's complete works too, but nothing is seen until then.
- `arguments` are the text the model wrote as JSON, with the types the tool asks for.
- When a reply ends in calls, `finish_reason` is `tool_calls`. Results come back as `tool` messages.

## Pictures

- `image_url` parts in user messages, always as base64 data URLs. The engine never fetches an address.
- PNG, JPEG, GIF (first frame) and BMP. The web app turns other formats into one of these. Photos are turned upright by their EXIF
  orientation.
- Several pictures in one message and over the conversation, each at its place in the text.
- A broken or enormous picture gives an error for that request only, and doesn't stop the engine.
- Looking at a picture shouldn't stop the other replies for longer than about a second.

## Figures

| What | Where it's sent | Used for |
|---|---|---|
| `prompt`: `{"tokens", "cached_tokens", "disk_tokens", "new_tokens"}` | in the stream, as soon as the prompt is read | "reading" becomes "thinking"; tokens of this turn |
| `usage`: `prompt_tokens`, `completion_tokens`, `prompt_tokens_details` with the same three | at the end, for each part of a paused reply | usage, prices, limits |
| `completion_tokens_details.reasoning_tokens` | at the end, optional | API |
| `timings`: `prompt_n`, `prompt_ms`, `predicted_n`, `predicted_ms` | at the end | speeds, how long a turn takes |
| `slot_list`: `{"ctx", "tokens", "busy"}` for each slot | `/health` | the slots on the node's page |
| `context_room`, if the slots share their room | `/health` | long conversations take turns instead of filling the card |
| `kv_token_bytes`, `state_bytes` | `/health` | how much memory other slot sizes would take |

`cached_tokens` are those that weren't read again, `disk_tokens` those of them that came from disk, and `new_tokens` those after the
last assistant message. `prompt_n` counts only what was really read. `/health`
answers in less than a second, also while the engine works.

## Memory, heat and disk

- It takes its memory at the start, or keeps to a limit it's given. Growing slowly over days ends with the watchdog stopping it
  ([limits](node-api.md#9-watchdog)).
- It leaves room for the rest of the machine: above `watchdog.min_ram_gib` of free RAM (2.5 GiB) with every slot full and a picture
  being read, not only when idle.
- The node reads temperatures and power itself, on AMD cards so far. An engine for another make needs that part of the node as well.

## Adding an engine

1. An adapter in `node/internal/engine/NAME/`, with the functions of `Adapter`; also `SlotReporter` and `Forgetter` if the
   engine can. Everything an admin may change is a setting with a type and a range. Paths are only in the configuration file.
2. Its name in `node/internal/config/config.go`, and where it's made in `node/cmd/node/main.go` (`buildEngine`).
3. Tests against a pretend engine, like [`fakeengine.go`](../node/internal/fakeengine/fakeengine.go), so that nobody needs a card
   for them.
4. Its settings in [`node-api.md`](node-api.md#settings).

## Checking an engine

Try these on the real card, with [the watchdog](node-api.md#9-watchdog) running:

| Try | Good when |
|---|---|
| The same request alone, same `seed`, once in one go and once with `pause_after: 100`, over thinking, answer and a tool call | the parts joined are the same text |
| If slots share their room: long conversations that don't fit together | they take turns, all are right, free RAM stays level |
| Six long replies on two slots, in slices | all finish, nothing is mixed up, a change takes about a second |
| Pause, restart the engine, send the conversation again | almost all of it comes from disk (`disk_tokens`) |
| Send 100,000 tokens while others write | the others go on; a short question is answered soon |
| Close the connection in the middle of a reply | the slot is free at once |
| Delete a chat while it's written and saved, then look in the folder and in the memory of the process | its request ends with `conversation_deleted`, and nothing of it is found |
| Kill it with SIGKILL while it saves, then start it | it starts, and answers as before |
| A long problem with a budget and notes, once in one go and once with `pause_after: 100` | each note is there once, in its place; thinking ends at the budget, and an answer or a tool call follows |
| All slots full, a picture, for an hour | RAM stays level and above the watchdog's limit |
| The same tasks as with the engine before | no fewer are solved |

How to measure and speed up an engine: the skill [`engine-optimization`](../.claude/skills/engine-optimization/SKILL.md). The
node's own API, as the web app sees it: [`node-api.md`](node-api.md).
