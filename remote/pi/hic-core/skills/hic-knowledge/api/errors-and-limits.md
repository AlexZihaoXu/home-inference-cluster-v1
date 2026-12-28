# API errors and limits
API limits (requests at once, size, tokens), empty answers, what to do for each error (400, 401, 429, 503).

## Limits

| What | Limit |
|---|---|
| Requests at once with one key | 10, waiting ones included |
| Requests at once for one person, all keys together | 20 |
| Size of a request | 32 MiB, unpacked, with pictures and earlier messages |
| Running requests together | 64 MiB for a person, 96 MiB for everyone |
| Messages, tools in a request | 5,000 messages, 512 tools |
| Longest answer, thinking included | 65,536 tokens unless set up differently, or the context if that is less |
| Context: prompt and answer | the model's `context_length` in `GET /v1/models` |
| API keys | 20 for a person |
| Artifacts | 500 for a person, 2 MB each, 256 MB with old versions, newest 200 versions of each |
| Notifications | 10 in 10 minutes, 60 a day for a person |
| Requests for artifacts or notifications | 60 at once, then 2 a second |

There is no limit on tokens, and no rate limit (requests a minute) for answers.

## What an error looks like

`{"error": {"message": "...", "type": "...", "param": "...", "code": "..."}}`. The header `Retry-After` often says how many seconds to wait.

## Errors in the request (4xx)

| Code | Meaning and what to do |
|---|---|
| 400 `context_length_exceeded` | The prompt is longer than the model's context. Shorten it or begin a new conversation. In pi: `/compact` |
| 400 `unsupported_parameter` | Leave out the field in `param`, such as JSON mode, `n` above 1, `logprobs` |
| 400 `invalid_json`, `invalid_value`, `missing_required_parameter`, `invalid_request` | The message says what to correct, `param` often names the field |
| 400 `unsupported_content`, `too_many_messages` | Only text and pictures are taken; at most 5,000 messages |
| 400 `remote_image_not_allowed` | Send the picture itself as `data:image/...;base64,...`, not a link |
| 400 `images_not_supported`, `image_role_not_allowed` | The model takes no pictures; or the picture isn't in a `user` message |
| 400 `unsupported_image_format`, `invalid_image` | Send PNG, JPEG, GIF or BMP, as correct base64 |
| 401 `missing_api_key` | Send the header `Authorization: Bearer YOUR_KEY` |
| 401 `invalid_api_key` | The message says why. Key wrong or deleted: make a new one. Switched off, or account disabled: ask an admin. Or its owner must first sign in and choose a new password |
| 403 `https_required` | Use `https://`, and replace the key: it went over the network unprotected |
| 404 `model_not_found` | Look up the id with `GET /v1/models` |
| 404 `unknown_url`, 405 `method_not_allowed` | The base URL ends in `/v1`, without more |
| 404 `not_found` | No such artifact, or not that version of it |
| 409 `newer_version` | The artifact changed meanwhile. Read the newest version, change that, send its number as `base_version` |
| 409 `invalid_value` | There are 500 artifacts already. Delete some on HIC's web page |
| 413 `payload_too_large` | Send less: fewer or smaller pictures, a shorter history |
| 413 `too_large` | The artifact is over 2 MB, or the 256 MB for artifacts are full: delete some on HIC's web page |
| 415 `unsupported_media_type` | Send `Content-Type: application/json` |
| 415 `unsupported_encoding`, 400 `invalid_encoding` | Send the body unpacked, or correctly as gzip or zstd |
| 421 `unknown_host` | Use exactly the address in Settings > API keys |

## Too much at once (429)

| Code | What to do |
|---|---|
| `too_many_requests` | Too many answers at the same time: send fewer. For artifacts and notifications: wait `Retry-After` |
| `too_much_at_once` | The running requests together are too large. Wait for some to end |
| `busy` | The model is full with others' requests. Try again after `Retry-After` |
| `too_many_notifications` | Wait, or send fewer |
| `too_many_wrong_keys` | Correct the key, then wait |

## Trouble on the server (5xx)

| Code | What to do |
|---|---|
| 503 `model_loading` | It's being loaded. Try again in a minute or two |
| 503 `model_unavailable` | It's offline or paused. Ask an admin |
| 503 `busy` | Too many large requests. Try again after 10 seconds |
| 503 `server_restarting` | HIC is being updated. Try again after some seconds; pi does it by itself |
| 502 `cut_off` | The model's node stopped or was restarted. Send the request again |
| 502 `engine_error`, 500 `internal_error` | Try again. If it stays, tell an admin the time and the header `X-Request-Id` |
| 504 `timeout` | It took longer than the node allows. Ask for less |

## No error code, but something is wrong

- **The answer is empty:** all tokens went into thinking. Raise `max_completion_tokens` or lower `reasoning_effort`.
- **The stream ends without `[DONE]`:** the last `data:` line has the error.
- **The connection breaks without streaming:** a proxy or the program gave up waiting, or the answer failed after a minute. Use `"stream": true`.
