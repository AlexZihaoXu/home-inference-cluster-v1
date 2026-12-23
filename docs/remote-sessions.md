# Remote sessions

Someone who works with [pi](https://pi.dev) on their computer types `/remote`. The session then shows on HIC's Code page, live, on
any device where they're signed in, and they can reply from there. Three parts: the pi package (`remote/pi/`), the server
(`web/server/src/remote/`), the page (`web/ui/src/remote/`).

## Rules

1. **Installed isn't shared.** A session is shared only after `/remote`, and pi's status line shows it the whole time.
2. **Nothing of a session is stored by the server:** not in the database, a log or a backup. It passes through. A page gets what
   happened before from pi itself. Kept is the row: name, folder, computer, last seen.
3. **What nobody looks at isn't sent.** While no page has the session open, pi sends only its row and state.
4. **Only the owner** sees a session or its row, in every route. To others, admins included, it doesn't exist.
5. **Replies need the computer's permission.** pi makes a code, the owner types it on the page, and pi itself checks it. The server
   never knows the code beforehand, and an API key alone is never enough. pi refuses every command until then.
6. **Secrets are hidden on the computer,** before anything is sent. This catches common forms, not all.
7. **pi never suffers.** HIC slow, gone or wrong: pi goes on, without a word lost or a key press late.
8. The package never updates itself and loads no code.

## pi and the server: `wss://HOST/v1/remote`

A WebSocket that pi opens. JSON texts, each with `t`. Both ignore what they don't know. The key goes in the first message, never in
the address. Without a good `hello` within 5 s the server closes. Both send a ping when 25 s were quiet (Cloudflare cuts at about 100).

pi says:

| `t` | Fields | When |
|---|---|---|
| `hello` | `v: 1`, `key`, `device {id, name, os}`, `session {id, name, folder}`, `state`, `facts`, `replies` | first; again after a reconnect |
| `state` | `state: "working" \| "question" \| "idle"`, `since` | `question`: a dialog waits. `idle`: your turn or finished, `ended: "done" \| "stopped" \| "error"` |
| `facts` | `model`, `level`, `context {used, size}`, `name` | when one changes |
| `snap` | `to` (viewer), `n`, `items[]`, `more`, `last` | the answer to `open`, in parts of at most 200 KB |
| `item` | `item` | a new item, or a whole new state of one with the same `id` |
| `add` | `id`, `text` | more text at the end of an item, joined for about 100 ms |
| `replies` | `allowed: boolean` | the permission changed |
| `pair` | `to`, `ok`, `left`, `wait` | the answer to a code: tries left, seconds to wait |
| `ack` | `id`, `ok`, `why` | what became of a command |
| `bye` | `why: "off" \| "closed"` | before leaving |

The server says:

| `t` | Fields | |
|---|---|---|
| `welcome` | `row`, `address` | `address`: of the page, for people |
| `no` | `code`, `text`, `retry` | refused: `key`, `version`, `limit`, `busy`. Without `retry` pi stops trying |
| `open` / `close` | `viewer` | a page opened or left the session; pi sends that viewer a `snap` |
| `watching` | `n` | pages that have it open |
| `code` | `viewer`, `code` | what the owner typed |
| `send` | `id`, `text` | a message for pi |
| `answer` | `id`, `item`, `choice` or `text` | the answer to a `question` item |
| `stop` | `id` | like Escape |
| `off` | `id` | end the sharing. The only one that works without permission |

Items, in order, each with `id` and `at`:

| `kind` | Fields |
|---|---|
| `user` | `text`, `images` (a number), `from: "pi" \| "hic"` |
| `text` | `text`, `open` while it's written |
| `thinking` | `text`, `open`, `ms` |
| `tool` | `tool: "run" \| "read" \| "edit" \| "write" \| "list" \| "find" \| "search" \| "page" \| "other"`, `name`, `what` (command, path, query, address), `state: "running" \| "ok" \| "error"`, `ms`, `add`, `del`, `lines`, `out` (its end, at most 8 KB), `cut`, `results [{title, url, text, date}]` for `search`, `page {url, title}` |
| `question` | `title`, `text`, `options[]`, `input: boolean`, `answer`, `by: "pi" \| "hic"` |
| `note` | `text`, `sort: "error" \| "compacted" \| "model" \| "other"` |

`search` and `page` are pi-web-access's `web_search`, `fetch_content` and `get_search_content`; the page draws them, and the sources
in an answer, with the parts of the web chat.

**Limits:** a message 256 KB; 10 live sessions a person; about 1 MB/s each, with more in short bursts; a snapshot 3 MB, the newest first
(`more`: earlier ones were left out). Over it, the server says `no` with `limit`. A page that can't keep up gets a new snapshot.

**Coming back:** pi tries again after 1, 2, 4 … 30 s, with some chance in it, and starts with `hello`. The server then asks for each open
page again, and the page replaces what it has: no gap, nothing twice. A command that was on its way fails with a message.

## The page and the server

`GET /api/remote` (rows and which are live), `GET /api/remote/stream` (SSE: rows as they change), `GET /api/remote/:id/stream` (SSE:
`snap`, `item`, `add`, `state`, `facts`, `replies`, `gone`), `POST /api/remote/:id/{code,send,answer,stop,off}`, `DELETE /api/remote/:id`
(an offline row), `DELETE /api/remote/devices/:id` (its rows). `DELETE /v1/remote/device` with the key and the device's id: when HIC is
removed from a computer.

A row that is offline is gray, can't be opened, and can be removed.

## How it looks in a terminal

For the package and the setup script. The aim is that it feels like a part of pi, not like an advert in it.

- **In pi only the theme's colors,** by name, so it's right in every theme: `accent` for the one thing to act on or look at (the chosen
  row, the code, the live mark), `text` for what is said, `muted` for what explains, `dim` for keys and paths, `success` only for done,
  `warning` only for "not now", `error` only for "didn't work". The setup script has the same roles with its own accent.
- **One accent at a time.** If two things in a block have the accent, one is wrong. Bold only for a title and the code.
- **Never by color alone:** `●` live, `○` not connected, `✓` done, `✗` failed, `›` the chosen row. All of it reads well with `NO_COLOR`.
- **One left edge.** Marks in the first column, text two further; what belongs to a line stands under its text. An empty line between
  blocks, none within. Values that belong together stand under each other. No boxes and no lines but those pi draws around its dialogs.
- **Short.** Sentence case, no exclamation marks, no emoji, no "·". At most 72 columns of text; at 60 it breaks well, at 40 it still reads.
  A block has at most 6 lines. What can be left out is left out: first what is dim.
- **Quiet.** Nothing moves or blinks. The status line is a few words and changes only when something is different. Nothing is printed into the
  conversation that the next message makes worthless: what passes is a widget or a status, and goes.
- **The end of every dialog names its keys,** in `dim`, the way pi does it.
