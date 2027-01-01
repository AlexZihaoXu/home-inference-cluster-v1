# Using the API from programs
API for programs and editors: base URL, key, example, endpoints, JSON, tools, pictures, streaming, artifacts.

HIC has an API like OpenAI's Chat Completions, so most programs and libraries for that work with it.

## Address, key, model

- **Base URL:** `https://YOUR-SERVER/v1`, always with `https://`. Settings > API keys shows the real one, with an example. In pi the address is `baseUrl` in `~/.pi/agent/models.json`.
- **Key:** Settings > API keys > "Create key". It's shown only once. Header: `Authorization: Bearer YOUR_KEY`.
- **Model:** `default`, always the one the web chat uses, also after the server changes to another. For a certain one, an `id` from `GET /v1/models`, for example `nemochonk-nano`.

```sh
curl https://YOUR-SERVER/v1/chat/completions \
  -H "Authorization: Bearer $HIC_KEY" -H "Content-Type: application/json" \
  -d '{"model": "default", "messages": [{"role": "user", "content": "Hello!"}]}'
```

- **Python:** `OpenAI(base_url="https://YOUR-SERVER/v1", api_key="YOUR_KEY")` from the package `openai`, then as usual.
- **Editors (such as VS Code extensions) and other apps:** choose "OpenAI compatible" there, and enter base URL, key and model id. Those that need Anthropic's API or `/v1/responses` don't work.
- **pi and opencode** have a setup command: Settings > API keys > "Set up a coding agent". Run it again to update or remove.

## Keys

- At most 20 for a person. A key begins with `sk-inf-`. The list shows its last 4 characters and its last use.
- pi keeps its key in `~/.pi/agent/auth.json`. Never show that file.
- Lost a key: make a new one. Leaked: delete it, and it stops at once, running answers too.
- It also stops when an admin switches it off or disables the account. After a new temporary password from an admin, keys work again once the person has chosen their own. Changing one's own password doesn't affect them.
- A key can't open web chats or settings. It can read, add and change its owner's artifacts, send them notifications, and connect pi's `/remote-control`.

## Endpoints

| Endpoint | For |
|---|---|
| `GET /v1/models`, `/v1/models/ID` | models with `available`, `context_length`, `images`, `tools`, `reasoning_efforts` |
| `POST /v1/chat/completions` | answers |
| `GET`, `POST /v1/artifacts` and `/v1/artifacts/ID` | list, read, add, update artifacts |
| `GET`, `POST /v1/notifications` | a message to the owner's devices |

**Not there:** `/v1/responses`, `/v1/completions`, embeddings, audio, files. Web pages of other sites can't call the API from the browser (no CORS).

Programs get the bare model: no system prompt, web search, Python, files or widgets of the web chat.

## Fields

- **Used:** `model`, `messages`, `stream`, `stream_options.include_usage`, `max_completion_tokens` (or `max_tokens`), `temperature`, `top_p`, `top_k`, `min_p`, `seed`, `stop` (up to 4), `tools`, `tool_choice`, `reasoning_effort`.
- **Leave out `temperature`, `top_p` and the like:** then the recommended values count.
- **Ignored:** `frequency_penalty`, `presence_penalty`, `logit_bias`, `parallel_tool_calls`, `user`, `metadata`, `store`, a function's `strict`, unknown fields.
- **Refused (400):** JSON mode (`response_format` other than text; ask for JSON in the prompt, or use a tool), `n` above 1, `logprobs`, audio, `web_search_options`, the old `functions`.

## Thinking, tools, pictures

- **Thinking** comes in `reasoning_content`, the answer in `content`. Both count towards `max_completion_tokens` (65,536 unless set up differently, or the context if that is less). With a small number the answer can be empty, with `finish_reason: "length"`.
- `reasoning_effort`: `none` (thinking off), `minimal` (thinks up to a limit), `low`, `medium`, `high`, `xhigh` or `max`. A level that the model lacks becomes the nearest one: `minimal` is then `low`. `reasoning_efforts` in `/v1/models` names those it has.
- **Tools:** functions only, at most 512. The program runs them itself and sends the result as a `tool` message with its `tool_call_id`.
- **Pictures:** only if the model has `images: true`, only in `user` messages, as `image_url` with `data:image/png;base64,...`. PNG, JPEG, GIF, BMP. Links aren't opened.

## Streaming and long answers

- Use `"stream": true` for long answers. While the model waits or reads, comments (`: keep-alive`) hold the connection open. Closing the connection stops the answer.
- Without streaming, many clients give up after 10 minutes. Raise the timeout.
- While answers take turns with others, streamed text comes steadily but some seconds late. "Even pace for API keys" in Settings > General turns that off.

## Artifacts and notifications

- **Find or read:** `GET /v1/artifacts?q=WORDS`, `GET /v1/artifacts/ID?version=N`.
- **Add:** `POST /v1/artifacts` with `{"name": "plan.md", "content": "..."}`, also `title` and `note`.
- **Update:** `POST /v1/artifacts/ID` with `{"base_version": 3, "content": "..."}`. On 409 `newer_version`, read the newest and change that one.
- Only the web page can delete artifacts or go back to an older version.
- **Notify:** `POST /v1/notifications` with `{"message": "Backup done"}`, one line, at most 200 characters. The answer is `{"sent": true, "devices": 2}`, or `"sent": false` with `why`: `off`, `no_device`, `open` or `failed`. `"anyway": true` sends it also while they're at the session (`open`).

Limits and error codes: `api/errors-and-limits.md`.
