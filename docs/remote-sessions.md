# Remote sessions

Someone who works with [pi](https://pi.dev) on their computer types `/remote`. The session then shows on HIC's Code page, live, on
any device where they're signed in, and they can reply from there. Three parts: the pi package (`remote/pi/`), the server
(`web/server/src/remote/`), the page (`web/ui/src/remote/`).

## Rules

1. **Installed isn't shared.** A session is shared only after `/remote`, and pi's status line shows it the whole time.
2. **Nothing of a session is stored by the server:** not in the database, a log or a backup. It passes through. A page gets what
   happened before from pi itself. Kept is the row: name, folder, computer, last seen; and of a computer when it was first seen and paired.
3. **What nobody looks at isn't sent.** While no page has the session open, pi sends only its row and state.
4. **Only the owner** sees a session or its row, in every route. To others, admins included, it doesn't exist.
5. **Replies need the computer's permission.** pi makes a code, the owner types it on the page, and pi itself checks it. The server
   never knows the code beforehand, and an API key alone is never enough. pi refuses every command until then.
6. **Secrets are hidden on the computer,** before anything is sent. This catches common forms, not all.
7. **pi never suffers.** HIC slow, gone or wrong: pi goes on, without a word lost or a key press late.
8. The package never updates itself and loads no code.

## What the permission means

Allowing replies on a computer is like giving someone its keyboard while pi runs there: pi can run commands, and read and change files.

- **Whoever is signed in to HIC as you** can use pi on that computer, for as long as a session is shared. So sign out on devices that
  aren't yours, and take care of your password.
- **So can whoever controls the server.** The code proves to pi that you allowed it once. After that pi believes the server that a
  message comes from you.
- **Hiding secrets catches common forms, not all.** Passwords and keys that look like ordinary words go to your open pages. Don't
  share a session that shows what nobody else may see.
- **A computer that HIC sees for the first time** is marked "New computer" until it's paired, or for a day. If you didn't share anything
  from it, someone may have your key: write nothing there, and delete the key in Settings, API keys.

**To turn it off:** "Stop sharing" on the page, or `/remote` in pi, ends one session. `/hic` in pi has "Turn replies off", which takes
back the computer's permission. `/hic remove` takes everything out of pi. Deleting the key in HIC ends all sessions that use it, at once.

## pi and the server: `wss://HOST/v1/remote`

A WebSocket that pi opens. JSON texts, each with `t`. Both ignore what they don't know. The key goes in the first message, never in
the address. Without a good `hello` within 5 s the server closes. Both send a ping when 25 s were quiet (Cloudflare cuts at about 100):
`{"t":"ping"}`, as WebSocket's own can't be sent by every client. Nobody answers it; after 90 s without a word the other one is gone.
In `hello`, `state` comes with `since` and `ended` beside it, `facts` is an object and `replies` true or false. Times are ms since 1970.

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
| `pair` | `to` (the `viewer` of the code), `ok`, `left`, `wait` | the answer to a code: tries left, seconds to wait |
| `ack` | `id`, `ok`, `why: "permission" \| "answered" \| "empty" \| "long" \| "there"` | what became of a command; the server has the words for people |
| `bye` | `why: "off" \| "closed"` | before leaving |

The server says:

| `t` | Fields | |
|---|---|---|
| `welcome` | `row`, `address`, `person {id, name}` | `address`: of the page, for people. `person`: whose key it is, as a permission is for one person |
| `no` | `code`, `text`, `retry` | refused: `key`, `version`, `limit`, `busy`, `off`. `retry`: try again after so many seconds; without it pi stops trying. Also later: the key was deleted, another pi shares the same session (`busy`), the owner ended it or removed the computer (`off`) |
| `open` / `close` | `viewer` | a page opened or left the session; pi sends that viewer a `snap` |
| `watching` | `n` | pages that have it open |
| `code` | `viewer`, `code` | what the owner typed |
| `send` | `id`, `text` | a message for pi |
| `answer` | `id`, `item`, `choice` (which of `options`, from 0) or `text` | the answer to a `question` item |
| `stop` | `id` | like Escape |
| `off` | `id` | end the sharing. The only one that works without permission |

Items, in order, each with `id` and `at`, and `cut` when something of it was left out:

| `kind` | Fields |
|---|---|
| `user` | `text`, `images` (a number), `from: "pi" \| "hic"` |
| `text` | `text`, `open` while it's written |
| `thinking` | `text`, `open`, `ms` |
| `tool` | `tool: "run" \| "read" \| "edit" \| "write" \| "list" \| "find" \| "search" \| "page" \| "other"`, `name`, `what` (command, path, query, address), `state: "running" \| "ok" \| "error"`, `ms`, `add`, `del`, `lines`, `out` (its end, at most 8 KB), `cut`, `results [{title, url, text, date}]` for `search`, `page {url, title}` |
| `question` | `title`, `text`, `options[]`, `input: boolean`, `answer`, `by: "pi" \| "hic"`, `there: true` when it can only be answered in pi |
| `note` | `text`, `sort: "error" \| "compacted" \| "model" \| "other"` |

`search` and `page` are pi-web-access's `web_search`, `fetch_content` and `get_search_content`; the page draws them, and the sources
in an answer, with the parts of the web chat.

What pi puts in them: `what` has one query or address a line if there are several. `out` of an edit is its patch, from the beginning; reading
and writing have only counts, not the content. A typed answer isn't told to anyone (`answer: ""`), as it may be a password. A session's
`name` is only one that was given: the first message would be content. `pi` in `from` is also what other extensions send.

**A question that isn't shown in full can't be answered from HIC.** If hiding secrets, cutting or cleaning changed anything in its title, text
or options, it has `there: true`, without `options` and `input`, and pi refuses an `answer` to it (`ack` with `there`): what was left out
may be the part that counts. Characters that aren't seen or turn the direction of text around count too.

**What the owner writes** reaches pi without control sequences and direction characters: it's shown in a terminal. Tabs and line breaks stay.
While pi makes room in its context, messages wait in the package; if replies go off or the sharing ends meanwhile, they're dropped. A message
that is already in pi's own queue, because it was working, can't be called back.

**A snapshot** is how things stood when its first part (`n: 0`) was sent, with the items in order over all parts; `last` ends it. pi goes on
sending `item` and `add` to everyone meanwhile: the server holds them back for that viewer until `last`. A viewer's id is for one
snapshot: whoever needs another gets a new id, and parts for an id that was closed go nowhere. pi can also begin again by itself for the same
viewer, with `n: 0`, when the session went to another branch.

**Limits:** a message 256 KB; what the owner sends 64,000 characters; 10 live sessions a person; about 1 MB/s and 100 messages/s
each, with more in short bursts (snapshots that were asked for don't count); a snapshot 3 MB, the newest items (`more`: earlier
ones were left out). Over it, the server says `no` with `limit`. A page that can't keep up gets a new snapshot. Texts that are
too long are cut, unknown fields and wrong items left out.

**Before the `hello`:** at most 20 connections of one address and 200 of all wait for it. One more of the same address gets 503; over 200 the
oldest is dropped, so strangers can't keep others out. A WebSocket with an `Origin` that isn't ours gets 403: Node and Bun send none,
browsers always do.

**Coming back:** pi tries again after 1, 2, 4 … 30 s, with some chance in it, and starts with `hello`. The server then asks for each open
page again, and the page replaces what it has: no gap, nothing twice. A command that was on its way fails with a message.

## The page and the server

`GET /api/remote` (rows and which are live), `GET /api/remote/stream` (SSE: rows as they change), `GET /api/remote/:id/stream` (SSE:
`snap`, `item`, `add`, `state`, `facts`, `replies`, `gone`), `POST /api/remote/:id/{code,send,answer,stop,off}`, `DELETE /api/remote/:id`
(an offline row), `DELETE /api/remote/devices/:id` (its offline rows). `DELETE /v1/remote/device?id=ID` with the key and the id pi gave in
`hello`: when HIC is removed from a computer. Its sessions end, its rows go.

- **A row:** `id`, `name`, `folder`, `device {id, name, os, new, paired}`, `live`, `seenAt`, and while live `state`, `since`, `ended`, `model`, `level`,
  `context`, `replies` (else null). The device's id is the server's own, not pi's. It's `new`
  when this person's HIC sees it for the first time, for a day or until it took a code typed on the page; that pi says it takes replies isn't enough. A session's page is `/code/ROW`. `paired`: a code was typed for it once. Until then the page says
  that one should only type what stands on one's own screen.
- **The rows' stream** begins with `rows {rows}`, which replaces all, then `row {row}` (new or changed) and `removed {id}`.
- **A session's stream** begins with `state`, `facts`, `replies`; 409 while it's offline. The data are the fields of pi's messages, without
  `t` and `to`. `snap` with `n: 0` starts over. `gone {why}`: `lost` (the stream stays, and goes on with a new `snap` when pi is back) or
  `off`, `closed`, `removed` (the stream ends).
- **The code** has six letters or digits. The page shows them in pairs (K7 42 QM) and sends them in capitals without the gaps.
- **The POSTs** answer once pi has: `code {code}` gives `{ok, left, wait}` and needs an open stream; `send {text}`, `answer {item, choice}` or
  `{item, text}`, `stop {}`, `off {}` give `{ok: true}`, or an error whose message is for people (409 refused or offline, 403 replies aren't
  allowed, 429 too many, 504 pi didn't answer).

**Questions that can't be seen whole:** the server sets `there` too, and takes away options and input, when its own limits, or characters that
nobody sees or that turn the direction around, changed something in title, text or options. It refuses an answer to such a question itself.
The page shows what there is and says where to answer.

**What pi can refuse a command with** besides the words above: `model` (none is chosen in pi) and `busy` (too many messages wait there). The page
gets a sentence of ours for each; a word we don't know is "pi didn't take this."

To try it without pi: `web/dev/fake-pi.ts` plays sessions through the real protocol.

A row that is offline is gray, can't be opened, and can be removed.

## The package

In `<agent folder>/hic/` (`~/.pi/agent`, or `PI_CODING_AGENT_DIR`), entered in pi's `settings.json` as a local package. The setup script puts
`hic.json` beside its files: `{"provider": "HOST", "address": "https://HOST"}`. The key stays in pi's `auth.json`; it's only used if the
provider's address in `models.json` is that of `hic.json`. The script gets the files from `/connect-pi.txt`: all of them in one text,
fixed when the server is built (`web/server/src/connect/pi-package.ts`), and checks its SHA-256, which it brings along. pi has the
package once, so it follows one server; the script of another one says so before it takes its place.

`state.json` there has the computer's id and the permissions, and stays when the files are replaced. A permission ends after 30 days
without use. It holds only on the computer it was given on: beside it is a hash of what tells the machine from others (host name, home
folder and machine id; on a Mac, whose host name changes, the hardware), which is never sent. On another one the file gives a new id and no
permission. Files: `remote/pi/README.md`.

After `/reload` a shared session goes on; after `/new`, `/resume` or `/fork` nothing is shared. What was done from HIC is marked in the
conversation with entries of type `hic`, which the model doesn't get. Slash commands from HIC aren't run: they arrive as text.

**Requests to HIC's models** go out with only what's new in the conversation, packed, whether a session is shared or not
([api.md](api.md#10-sending-only-whats-new)). The package registers HIC's provider again, with pi's own implementation of OpenAI's format and a
`fetch` below it; models, key and everything else stay as `models.json` and `auth.json` have them. It remembers names of conversations (hashes),
not what is in them. Whatever it doesn't expect goes out the way pi wrote it. To look for a fault: `"threads": false` in `state.json`.

`/hic remove`, or `node <package>/remove.mjs --plan` and `--yes`: takes out the package's entry, the provider, the key, the default model
if it's HIC's, choices for its models, copies of `auth.json` with a key that the setup script made (unless they're to be kept), the
permissions and the package's files; `--plugin` only what belongs to sharing. A file with comments is left as it is, with what to do.
A folder outside of pi's own isn't deleted, nor files in it that aren't ours; of a link only the link goes, whatever is behind it.

## How it looks in a terminal

For the package and the setup script. The aim is that it feels like a part of pi, not like an advert in it.

- **In pi only the theme's colors,** by name, so it's right in every theme: `accent` for the one thing to act on or look at (the chosen
  row, the code, the live mark), `text` for what is said, `muted` for what explains, `dim` for keys and paths, `success` only for done,
  `warning` only for "not now", `error` only for "didn't work". The setup script has the same roles with its own accent.
- **One accent at a time.** If two things in a block have the accent, one is wrong. Bold only for a title and the code.
- **Never by color alone:** `●` live, `○` not connected, `✓` done, `✗` failed. The chosen row has `→` in pi, as in its own lists, and
  `›` in the setup script. All of it reads well without colors. (pi itself doesn't know `NO_COLOR`.)
- **One left edge.** Marks in the first column, text two further; what belongs to a line stands under its text. An empty line between
  blocks, none within. Values that belong together stand under each other. No boxes and no lines but those pi draws around its dialogs.
- **Short.** Sentence case, no exclamation marks, no emoji, no "·". At most 72 columns of text; at 60 it breaks well, at 40 it still reads.
  A block has at most 6 lines, but for the list of what is removed. What can be left out is left out: first what is dim.
- **Who can do what is said:** whose HIC it is from the start (`…, for NAME`), and at the code and in `/hic` that whoever is signed in there as
  that person can then use pi here.
- **Quiet.** Nothing moves or blinks. The status line is a few words and changes only when something is different. Nothing is printed into the
  conversation that the next message makes worthless: what passes is a widget or a status, and goes.
- **Nothing jumps.** What changes stands at the end of its line: the status is `● Shared with HIC`, then `, replies on`, then `, 1 viewer`;
  not connected it's `○ Shared with HIC, not connected`. Behind the code it's `until 15:42`, or `✗ wrong, 4 tries left`. With the next
  message what the widget said goes, and a code that is still needed takes one line, at the same place.
- **In the conversation** there's only what happened: `From HIC:` above a message, `Answered from HIC: …`, `Stopped from HIC`, in `muted`. The
  colon ties it to what follows, as pi puts an empty line between.
- **Dialogs** have pi's line above and below, a bold title in `text`, then what there is to know, then the choices. Names on the left, values
  under each other; where that's too narrow a value goes under its name. The end names the keys, in `dim`, the way pi does it.
