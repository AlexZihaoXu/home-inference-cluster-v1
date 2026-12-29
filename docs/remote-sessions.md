# Remote sessions

Someone who works with [pi](https://pi.dev) on their computer types `/remote-control`. The session then shows on HIC's Code page, live, on
any device where they're signed in, and they can reply from there. Three parts: the pi package (`remote/pi/`), the server
(`web/server/src/remote/`), the page (`web/ui/src/remote/`).

## Rules

1. **Installed isn't on.** Remote control is on for a session only after `/remote-control`, and pi's status line shows it the whole time. If it
   was on when pi closed, it's on again when the session is opened again, until somebody turns it off.
2. **Nothing of a session is stored by the server:** not in the database, a log or a backup. It passes through. A page gets what
   happened before from pi itself. Kept is the row: name, folder, computer, last seen; and of a computer when it was first seen. What goes to
   people's devices from it, and only encrypted: [notifications.md](notifications.md#what-others-can-see).
3. **What nobody looks at isn't sent.** While no page has the session open, pi sends only its row and state, with how many commands run in the
   background. What one of those writes, and a file or folder, is sent only while somebody has it open.
4. **Only the owner** sees a session or its row, in every route. To others, admins included, it doesn't exist.
5. **Turning it on is the permission.** Who types `/remote-control` allows replies to that session, until it's turned off. pi says at once whose
   HIC it goes to, so that somebody else's key is noticed. (Before 1.1.0 of the package replies needed a code from pi as well.)
6. **Secrets are hidden on the computer,** before anything is sent. This catches common forms, not all.
7. **pi never suffers.** HIC slow, gone or wrong: pi goes on, without a word lost or a key press late.
8. The package never updates itself and loads no code.

## What remote control means

Turning it on is like giving someone the keyboard while pi runs there: pi can run commands, and read and change files.

- **Whoever is signed in to HIC as you** can use pi on that computer, for as long as it's on for a session. So sign out on devices that
  aren't yours, and take care of your password.
- **So can whoever controls the server.** pi believes the server that a message comes from you.
- **Hiding secrets catches common forms, not all.** Passwords and keys that look like ordinary words go to your open pages. Don't
  turn it on for a session that shows what nobody else may see.
- **A computer that HIC sees for the first time** is marked "New computer" until you open one of its sessions on the page, for a day at most. If you didn't turn on remote control
  there, someone may have your key: write nothing there, and delete the key in Settings, API keys.

**To turn it off:** `/remote-control-off`, in pi or in the message box of the page, ends one session; so does "Turn off remote control" in the menu of its row in the list (right click, or a long press). `/hic remove` takes everything out of pi.
Deleting the key in HIC ends all sessions that use it, at once.

## pi and the server: `wss://HOST/v1/remote`

A WebSocket that pi opens. JSON texts, each with `t`. Both ignore what they don't know. The key goes in the first message, never in
the address. Without a good `hello` within 5 s the server closes. Both send a ping when 25 s were quiet (Cloudflare cuts at about 100):
`{"t":"ping"}`, as WebSocket's own can't be sent by every client. Nobody answers that one; after 90 s without a word the other one is gone.
pi also asks how far HIC is, every 10 s: `{"t":"ping","n":N}`, which the server answers with `{"t":"pong","n":N}`.
`can` in `hello` says what else the package understands: `name` since 1.2.0, `programs` since 1.4.0, `commands` since 1.5.0 (`/new` since 1.6.0, `/reload` since 1.27.0), `files` since 1.8.0, `browse` since 1.9.0, `parts` since 1.30.0 (any file, [piece by piece](#parts)), `interrupt` since 1.13.0 (not in a pi without a screen, which keeps what waits when it's stopped), `tree` (with `find`) since 1.14.0, `agents` for [subagents](#helpers), `steer` when those at work can be [written to](#tell), `ready` since 1.25.0 when those that are done can be too, and one can be interrupted, `server` since 1.19.0 where there is a line to show [how the server is doing](#server), `jobs` since 1.23.0 with the extra for [scheduled jobs](scheduled-jobs.md).
In `hello`, `state` comes with `since`, `ended` and `running` beside it, `facts` is an object and `replies` true or false. Times are ms since 1970.

pi says:

| `t` | Fields | When |
|---|---|---|
| `hello` | `v: 1`, `key`, `device {id, name, os}`, `session {id, name, folder, after}`, `state`, `facts`, `replies`, `can` | first; again after a reconnect |
| `state` | `state: "working" \| "question" \| "idle"`, `since` | `question`: a dialog waits. `idle`: your turn or finished, `ended: "done" \| "stopped" \| "error"`. `running`: how many commands run in the background, since 1.4.0, and subagents that aren't done (a workflow counts as one, and its subagents not beside it). `room: true`: pi summarizes the conversation |
| `facts` | `model`, `level`, `context {used, size}`, `name`, `own` (the model is one of HIC's) | when one changes |
| `snap` | `to` (viewer), `n`, `items[]`, `more`, `last` | the answer to `open`, in parts of at most 200 KB |
| `item` | `item` | a new item, or a whole new state of one with the same `id` |
| `add` | `id`, `text` | more text at the end of an item, joined for about 100 ms |
| `programs` | `list [{id, command, state, ms, code, left, watched, monitor}]` | the commands in the background, all of them, and since 1.24.0 the monitors on them (`command` is `monitor "PATTERN": COMMAND`, and their output says how the looks went). Each monitor, also one with a command of its own, has `monitor: true` since 1.25.0, and the page lists them apart. Sent when a page opens, and when one begins, ends or is over |
| `agents` | `list [{id, name, task, state, ms, steps, tokens, model, level, speed, now {tool, what}, writes, background, call, workflow, flow, awaits}]`, `asks` | pi's [subagents](#helpers) and [workflows](#workflows), all that work or wait and those that ended, the newest last, at most 50: when a page opens, and on each change, about once a second at most. `writes`: what its model still writes, `{tool, what}` of the next step or `true` for text, since 1.28.0. Only if `can` has `agents` |
| `jobs` | `list [{id, name, when, where, state, next, runs, most, helper, last {ago, end, line}}]` | pi's [scheduled jobs](scheduled-jobs.md), at most 50: when a page opens, and when one of them changes. Its run is a subagent, `helper` is its id. The server keeps none of it. Only if `can` has `jobs` |
| `commands` | `list [{name, kind, about, takes, needs, now, options}]` | the [slash commands](#slash-commands) that can be given from HIC |
| `waits` | `list [{text, cut, files}]` | the messages from HIC that pi hasn't begun with, the last 20, `files` as names, since 1.14.0: when a page opens, and when one is added or read. So a page that is loaded anew still shows them |
| `todos` | `list [{text, now, state, why}]`, `state: "open" \| "now" \| "blocked" \| "done"` | the [to-do list](#to-do-list) that the model keeps, all of it, since 1.20.0: when a page opens (also an empty one), and on each change. `now`: the item in other words, for while it's at it. `blocked` since 1.27.0, with `why`: what it waits for |
| `out` | `to`, `text`, `fresh`, `cut`, `gone` | what one of them writes, the answer to `look` |
| `agent` | `to`, `id`, `items[]`, `cut`, `gone`, `tree[]`, `treeCut` | what a subagent did, the answer to `look`: all of it each time. `tree` only of a [workflow](#workflows) |
| `file` | `to`, and `folder`, `text`, `picture`, `media` or `none` | what is at a path of the session's folder, the answer to `look` with `path` ([below](#browse)) |
| `tree` | `to`, `folders [{path, fresh, list, gone, more, none}]` | what is in the open folders of a tree, then what changes ([below](#tree)) |
| `replies` | `allowed: boolean` | the package is always `true`; before 1.1.0 it was `false` until a code was typed |
| `ack` | `id`, `ok`, `ran` (it was a slash command), `hits` and `more` (for `find`), `why: "permission" \| "answered" \| "empty" \| "long" \| "there" \| "unknown" \| "stays" \| "files" \| "disk" \| "plain" \| "over" \| "many" \| "full"` | what became of a command; the server has the words for people |
| `bye` | `why: "off" \| "closed" \| "new"` (another session begins in its place) | before leaving |

The server says:

| `t` | Fields | |
|---|---|---|
| `welcome` | `row`, `address`, `person {id, name}` | `address`: of the page, for people. `person`: whose key it is; pi shows the name |
| `no` | `code`, `text`, `retry` | refused: `key`, `version`, `limit`, `busy`, `off`. `retry`: try again after so many seconds; without it pi stops trying. Also later: the key was deleted, another pi has remote control on for the same session (`busy`), the owner ended it or removed the computer (`off`) |
| `open` / `close` | `viewer` | a page opened or left the session; pi sends that viewer a `snap` |
| `watching` | `n` | pages that have it open |
| `pong` | `n` | the answer to a `ping` with `n` |
| `send` | `id`, `text`, `files [{id, name, type, size}]` | a message for pi. With [files](#files) only if `can` has `files` |
| `answer` | `id`, `item`, `choice` (which of `options`, from 0) or `text` | the answer to a `question` item |
| `stop` | `id` | like Escape |
| `interrupt` | `id` | stops it too, and gives it at once the messages from HIC that waited, in their order. pi would put them into the input on its screen; the package takes them out of there. Without one that waits, or while pi makes room, it does nothing. Only if `can` has `interrupt` |
| `name` | `id`, `text` | a new name for the session; pi's own name changes. Only if `can` has `name` |
| `look` / `unlook` | `id`, and `program` with `look` | a page opened or closed the output of a command in the background, or the steps of a subagent or the tree of a workflow, by its id. Only if `can` has `programs`, or `agents` |
| `look` | `id`, `path` | a page opened a file or folder ("" is the session's own); `unlook` ends it. Only if `can` has `browse`, as `give` |
| `tree` | `id`, `open [path]` | these folders are open in a page's tree now, besides the session's own; again with the same `id` when others are. `unlook` ends it. Only if `can` has `tree`, as `find` |
| `find` | `id`, `words` | files by a part of their name; `unlook` calls it off, and then there is no `ack` |
| `give` | `id`, `to`, and `path` or `item` and `n` | bring a picture of the folder, or the nth of an item, to `POST /v1/remote/files/TO`. With `path`, `from`, `most` and `load`: [a piece of any file](#parts). Only if `can` has `parts` |
| `end` | `id`, `program` | stop that command, subagent, or workflow with all its subagents; or remove that scheduled job (`j1`), with the run that is at work. The `ack` comes when it has ended |
| `tell` | `id`, `program`, `text`, `interrupt` | a [message for a subagent](#tell), also one of a workflow, by its id. The `ack` comes at once. Only if `can` has `steer`. With `interrupt: true` and no `text` it ends the step that one is at, for what waits there; only if `can` has `ready` |
| `restarting` | | the server stops in a moment and is back soon ([below](#when-hic-is-away)), since 1.28.0. pi waits with its next request, and tries to connect again every 3 s at most. An older package passes over it |
| `off` | `id` | end remote control. |
| `server` | `state: "ready" \| "starting" \| "offline"`, `slots`, `requests`, `waiting`, `watts`, `temp` | [how the server is doing](#server); `null` for what isn't known. Only if `can` has `server` |

Items, in order, each with `id` and `at`, and `cut` when something of it was left out:

| `kind` | Fields |
|---|---|
| `user` | `text`, `images` (a number), `from: "pi" \| "hic"`, `typed` when pi made more of what was sent, `files` (names of those that came along, but for the images in `images`), `waits: true` only among the items of a subagent: it [hasn't read this yet](#tell); there also `by`, `who` and `asks`: [who wrote it](#between) |
| `text` | `text`, `open` while it's written |
| `thinking` | `text`, `open`, `ms` |
| `tool` | `tool: "run" \| "read" \| "edit" \| "write" \| "list" \| "find" \| "search" \| "page" \| "other"`, `name`, `what` (command, path, query, address), `state: "running" \| "ok" \| "error"`, `ms`, `add`, `del`, `lines`, `out` (its end, at most 8 KB), `cut`, `writing: true` while the model still writes the call, `images` (how many pictures it gave the model), `results [{title, url, text, date}]` for `search`, `page {url, title}` |
| `question` | `title`, `text`, `options[]`, `input: boolean`, `answer`, `by: "pi" \| "hic"`, `there: true` when it can only be answered in pi |
| `note` | `text`, `sort: "error" \| "compacted" \| "model" \| "thinking" \| "command" \| "other"` |

`search` and `page` are pi-web-access's `web_search`, `fetch_content` and `get_search_content`; the page draws them, and the sources
in an answer, with the parts of the web chat.

What pi puts in them: `what` has one query or address a line if there are several. `out` of an edit is its patch and of a written file
its text (since 1.14.0), from the beginning; if a session is too long to be sent whole, the files' texts go first. Reading has only counts, not the content. A typed answer isn't told to anyone (`answer: ""`), as it may be a password. A session's
`name` is only one that was given: the first message would be content. `pi` in `from` is also what other extensions send.

**A call is told while it's written,** two or three times a second, as a file or a script can take a minute: an item with `writing` and, in `out`, about the last 2,500 to 5,000 characters of the
file, of the command, or of the change with `-` and `+` before its lines. What could still become a secret waits. Once the call is complete it's told as before, without `writing`. The libraries of pi end a text or
a thought only with the whole answer; the package ends it when the next part begins, and opens it again should it go on.

**A question that isn't shown in full can't be answered from HIC.** If hiding secrets, cutting or cleaning changed anything in its title, text
or options, it has `there: true`, without `options` and `input`, and pi refuses an `answer` to it (`ack` with `there`): what was left out
may be the part that counts. Characters that aren't seen or turn the direction of text around count too.

**What the owner writes** reaches pi without control sequences and direction characters: it's shown in a terminal. Tabs and line breaks stay.
While pi makes room in its context, messages wait in the package; if remote control ends meanwhile, they're dropped. A message
that is already in pi's own queue, because it was working, can't be called back.

<a id="files"></a>
**Images and other files** go along with a message: pasted, dropped or picked on the page, at most 20 and 30 MB together. The page sends text and files as one form to
`POST /api/remote/:id/send`. The server keeps them in memory only (`carry.ts`), at most 64 MB on their way for one person and 128 MB for all, and tells pi their ids; pi fetches each with
`GET /v1/remote/files/ID` and its key, which works only for the person who sent them. They're gone from the server when pi has answered, or after 90 s: no file, no row, no log.
On the computer the package saves them in a new folder that only the user can read (`hic-files-…` in the system's folder for temporary files), all of them or none, under names that are safe on every
system. The message ends with where they are: `[Files sent from HIC, saved on this computer: …]`, which the page doesn't show. PNG and JPEG are in the message itself too, if the model
can see images; the page makes those two out of other formats. The folders go after 3 days, and with `/hic remove`.
Files can go along with a skill, but not with a command or a prompt template (`plain`): a template may leave out what stands after it. pi only tells pages how many images there are;
the page then asks for each one when it comes into sight ([pictures](#browse)).

<a id="slash-commands"></a>
**Slash commands** come as `send`, like any message: the package looks whether it's one, as pi does with what is typed there. If so, the `ack` has `ran: true`,
and no `user` item comes of it. `/compact [what to keep]`, `/thinking LEVEL`, `/model PROVIDER/MODEL`, `/name NAME`, `/new` and `/reload` are done by the package, as pi keeps its own
commands from extensions; commands of other extensions are given to pi. Prompt templates and skills are messages that pi writes out: their `user` item has `typed`,
which is what was sent. pi's other commands (`/settings`, `/tree`, `/fork` ...) and the package's own are refused with `inpi`: they need pi's screen, or would end remote control. Anything else
that begins with `/` is a message, as in pi. `/compact` stops what pi is doing, as there; its `ack` comes once pi has begun, or after 10 s, and meanwhile the state is `working` with `room: true`.
`/new` ends this session, with what pi does and its commands in the background, as it does in pi (`bye` with `why: "new"`). The new one has remote control for the same person, also when `/new` was typed in pi, and says in `hello` which one it was begun
from (`session.after`, pi's id); its row has `after`, that one's row, and every page that has the old one open goes there.
`/reload` is refused with `atwork` while pi works or makes room, as pi does it only when it's idle. Its `ack` comes before pi begins; then the connection ends without a `bye` and is there again a moment later, and pages stay open.
What a command of an extension shows only in pi's window isn't seen in HIC; its questions are.

`commands` has what the page suggests: `name`, `kind: "pi" | "extension" | "prompt" | "skill"`, `about`, `takes` (what can come after it), `needs: true` if something has to, `options [{value, label}]` and
`now`, the one in use. It goes to every page when one opens the session, and when the model or the level changes; at most 200 commands and 1,000 models (HIC's own first, then the one in use), descriptions cut and without secrets. Each that was done is marked
in pi's conversation: `From HIC: /thinking high`.

**A snapshot** is how things stood when its first part (`n: 0`) was sent, with the items in order over all parts; `last` ends it. pi goes on
sending `item` and `add` to everyone meanwhile: the server holds them back for that viewer until `last`. A viewer's id is for one
snapshot: whoever needs another gets a new id, and parts for an id that was closed go nowhere. pi can also begin again by itself for the same
viewer, with `n: 0`, when the session went to another branch.

**Commands in the background** ([what they are](background-commands.md)). While some run, a strip on top of the reply box names them; it unfolds to what
one writes, or to a list when there are several. One that ends says how it went and leaves the strip after 2 seconds, or once the strip is folded again. The
sessions list then says "1 running in the background" and no longer "Finished". All of them are in the panel at the side.

`state` is `running`, `stopping`, `done`, `failed` (with `code`, if it could be
started), `stopped` or `time` (its time was up); `ms` how long it runs or ran, and not since when, as two clocks differ; `left`: another command left it behind.
`command` has secrets hidden and at most 2,000 characters. The id is the package's own (`bg-3`), and `end` takes only one that is in its list, exactly as it's
written there: a process number means nothing to it. It does what `x` in `/ps` does, so pi's model is told that the user stopped it.

`out` with `fresh` replaces what the page has: first the last 64 KB, from the start of a line (`cut`: there was more). After that, what is added, four times a
second at most. When it's more than 32 KB at a time, for all that look together, the rest is skipped and it begins again with the end, twice a second at most:
a command that never stops writing costs about 64 KB/s. Colors and other signs for a terminal are taken out, and secrets as everywhere. The end of a
line that isn't over is held back while it could be the beginning of a secret, for a second at most: it may be a question. A line that is written over keeps its
`\r`. `gone`: there is no such command. At most 8 look at the same time.

<a id="browse"></a>
<a id="helpers"></a>
**Subagents** are other agents that pi gives a task, each with a context of its own. The step in the conversation (a `tool` item with the name `agent`) says what one was asked and, while it
works, what it does right now. Steps next to each other are one list, which folds once all of them are done. A step finds its subagent by `call`; one that isn't in the list (any more) is a plain step.
Subagents are also in the strip and the panel, with the commands, and are stopped there in the same way. Opening one shows its steps, live and with the parts of the conversation, but nothing in it can be answered.

`state` is `waiting` (for its turn, as only a few work at once), `running`, `stopping`, `done`, `failed` or `stopped`; `ms` how long it works or worked. `task` and `now.what` are one line of at most 200 characters.
Ids are never the same as those of commands. `agent` has the newest 100 items, at most 180 KB, and comes again when something changed, about once a second at most. `cut`: there were earlier ones; those that the page
has already stay there. The server takes only the fields it knows, and leaves out questions. It keeps no list and no steps. What it gets from a package without `agents` in `can` it doesn't pass on.

<a id="tell"></a>
**A subagent at work can be written to.** Below its steps in the panel is a small box, while it works or waits for its turn, if `can` has `steer`; not in the strip, and not for a workflow itself, only for each of its subagents. It has no
files and no commands. The subagent reads the message after the step it's at. Until then the message is the last of its items, with `waits: true`, and looks like one that waits for pi. Once it's read it stands among the others, without `waits`
and with another `id`. The server takes `waits` only from the items of a subagent, and keeps nothing of it. pi refuses with `unknown` (no such subagent), `over` (it's done, or being stopped), `many` (10 messages that it hasn't read
yet), `empty` or `long`; the text is then in the box again. On its way to pi the page shows the message already, dimmed, until pi's item with the same text is there, so pi sends `agent` at once. Of one that ended first the page says so. What was typed and not sent is still there when the subagent is opened again; once the subagent has ended, only until it's closed.

**One that is done can be written to as well,** if `can` has `ready`, and it goes on from there. `tells: true` in the list says of each whether it takes a message now, so the box is there for these; a package without `ready` doesn't say it, and the box is only there for those at work. `ready: true` beside `state: "done"` is one that
[stays ready for messages](subagents.md#ready): it stands with those at work, not among the finished, and "End" lets it go. A page or a server that doesn't know the word shows it as finished. `full`: 20 work or wait already.
A message in its items has `by: "agent"` if the main agent wrote it, its task too; the page then says "Main agent" above it. At the last one that waits is "Interrupt" while the subagent is at a step (`POST …/interrupt` with `{agent}`, which goes to pi as `tell`: an older package would take `interrupt` for the session itself).

<a id="between"></a>
**[Agents that write to each other](subagents.md#messages),** since 1.28.0. A message is a `tool` item with the name `message`, whose `what` says what it did and to whom: `to a2: TEXT`, `ask a2: TEXT` (it needs a reply), `interrupt a2: TEXT`, `reply a2: TEXT`, `close q1: not needed` or `close q1: already answered`, `list` (who is there); `main` is the main agent. Until the call has run, a reply
has the question's number in place of the name. The page makes words of it, and takes a tool of this name whose `what` looks otherwise for another package's. As long as there is no reply, a subagent's own item has `waits: true`; for the conversation, whose items don't change any more, `asks` beside the `list` of `agents` has their ids. `awaits` of a subagent, in the list and in a workflow's tree: its `state` is `waiting`, but for a reply
of these (`main` or ids), and not for its turn. A message in a subagent's items has `who` (an id) beside `by: "agent"` if another subagent wrote it, and `asks: true` if it needs a reply. All of these are left out if there is nothing to say, so an older package looks as before, an older server drops them, and an older page shows such a step as one of any tool and "Waiting for its turn".

<a id="workflows"></a>
**A workflow** is a script of pi's that has subagents work in steps. It's an entry of `agents` itself, `task` is what it's about, with `flow {phase, total, done, failed, running, waiting}`: how many of its subagents are how far (`failed`: also those
that were stopped). Its subagents have its id as `workflow`; the strip and the list show the workflow in place of them. The step in the conversation (a `tool` item with the name `workflow`) finds it by `call`. It shows a small tree while it runs:
of more than 6 beside each other only those at work, the others are counted. The panel has all of it, and a click on a subagent opens its steps in front of the tree. The workflow can be stopped there, and each subagent alone once it has begun.

`tree` is a list of `{id, parent, kind, title, state, helper, step, steps, ms, tokens, model, level, speed, now, error, count, n}` in the order of the script, parents before their children. `kind` is `phase`, `parallel` (all of its items at once), `pipeline` (each
item goes through the steps on its own), `item` or `helper`. `helper` is the id to look at or stop, once it has begun. `steps` of a `pipeline` is how many steps it has; `step` of its `item` the one it's at, and of what hangs on that item the one
it belongs to. `count` are the subagents below a branch, also those that were left out, and `n` how many parts a group was given, also those that needed no subagent. `error` of an `item`: the script went wrong there. An `item` with a single subagent is
shown as that subagent, except in a pipeline of several steps. `items` has what the script said (`note`), its error and its result (`text`), which stand below the tree. An `id` stays the same, so nothing moves while states change.

The server lets through at most 600 pieces, 20 levels and 180 KB, with titles of at most 200 characters. It leaves out what has an unknown kind or state, an id that was there already, or a parent that didn't come before, with all that hangs on it;
so there are no circles. `treeCut`: something was left out for its size.

**Files of the session's folder** can be looked at, never changed. A path is relative to that folder; whatever leads out of it, also over a link, is `none` with `outside`. What is open follows the disk, which is asked once a
second. `folder {list [{name, dir, size}], more}`: folders first, at most 1,000 entries. `text {from, del, add, size, fresh, whole, cut}` is a change to what the page has: at `from` take out `del` characters and put in `add`;
`fresh` begins with nothing, `whole` says that it's all there now. Texts come in pieces of 64 KB up to 1 MB (`cut`: the file goes on). `picture {size, v}`: the page fetches it, again when `v` is another one.
`media {size, v, type}`: a video or a sound, known by its first bytes, which the page plays.
`none {why, size}`: `missing`, `outside`, `secret`, `denied`, `large`, `other` (nothing that can be shown), `failed`. Files that are there to hold secrets (`.env`, `*.pem`, what is in `.ssh` …) aren't shown; in others
secrets are hidden as everywhere. Looks at files, commands and subagents count together, at most 8. Of a link that leads out a list has only the name. A size is as it was when the folder last changed.

<a id="tree"></a>
**A tree of folders** is one stream for all that are open in a page (`remote/pi/hic-core/src/tree.ts`): at most 200 besides the session's own, which always is, and 4 such pages of a session, apart from the 8 looks.
The page says with each click which are open now; what stays open isn't sent again. For a folder: `fresh` begins with nothing; `list` has the entries that are new or different and `gone` the names that went; `more` as above; `none` is why there's nothing.
A page sorts them itself, as pi does. A message has about 64 KB, so a large folder comes in several; all open folders of a page together have at most 20,000 entries, and what is over that is `more`.
pi asks the disk once a second with one question (`stat`) for each folder, whoever has it open, and reads only those that changed: for 200 folders that's about 10 ms of a processor a second, and never more than a tenth of the
time on a slow disk. After reading a folder it looks once more whether it's still the same one: if a link took its place meanwhile, nothing of it is told. (A file is only read if it's the very one that was found in the folder.)
Reading counts 50 and the entries for each folder: 50,000 at once, then 20,000 a second, so whoever opens and closes folders without end doesn't keep the computer busy. A pi that can't read as fast as folders are opened only hears of the last ones.

**Finding files** (`remote/pi/hic-core/src/find.ts`): each word has to be somewhere in the path, large or small letters are the same, and the best come first: the name itself, its beginning, the beginning of a word in it, a part of it, then its folders. The answer
has at most 100 paths of files, relative to the session's folder. pi walks through the folder once and keeps the names for 10 s, as people type one letter after the other; it stops after 4 s, 100,000 files or 20,000 folders (`more`), or half a
second after nobody waits any more. Then it looks for the best for at most 4 s. It doesn't go into `.git`, `node_modules`, `dist`, `build`, `target`, `.gradle`, `venv` and the like, nor into folders for keys, nor over links, and leaves out what the `.gitignore` files in the session's folder say
(`remote/pi/hic-core/src/ignore.ts`, as git reads them, up to 32,000 characters of patterns for a folder; those above it and git's own settings aren't asked). Each path that is told was looked at just before: a file, and in the folder. At most 3 at a time in a session: another one calls off the oldest.

**A package before 1.14.0** has neither. The server answers 501, and the page looks at 2 folders at a time instead, which take turns: one that was just opened at once, the others every 1.5 s; there's no search.

**The panel beside a session** (`web/ui/src/remote/Files.tsx`, `Tree.tsx`) has the tree in a column and the open file next to it. Under 560 px the two take turns: Back and Escape go from the file to the tree.
On a phone there is no tree: each folder and the open file is a page (`PhoneFiles.tsx`, see [the pages of a phone](#the-pages-of-a-phone)). On top is what pi changed in this session, worked out from its steps, with the lines added and removed. The page also follows the folders of those files, 20 at most, whether they're open or not: a file that isn't
in the list of its folder any more is marked "Deleted" and can't be opened. (One that was renamed too, as pi's steps don't tell that.) Of more than 300 rows only those in sight are drawn. What is open is remembered while the app is open, not longer.

<a id="the-pages-of-a-phone"></a>**The pages of a phone** (`web/ui/src/files/browser/`): under 768 px, a chat's files, a session's folder, the artifacts and the activities are shown as in the iPhone's Files app. `Pages.tsx` lays pages over one another: what is opened
comes in from the right, and Back, Escape or a swipe to the right (`hooks/use-drawer-swipe.ts`) takes the upper one away, and at the first one closes them all. The pages below stay as they are. `Folder.tsx` is one folder, `Items.tsx` what is in it, as icons
or as a list, and `Find.tsx` the search at the bottom. How things are shown and sorted is kept on the device. In a session, folders have no number of items and files no date, as pi doesn't tell them.

**Pictures** (PNG, JPEG, GIF, WebP, AVIF, at most 20 MB) of the folder, and those of the conversation: what was sent in a message or what a tool gave the model, exactly as the model got it, wherever it was from. The page asks
for one, the server tells pi a place, pi brings it with its key, and the page has it: in memory only, checked by its first bytes on both sides, and gone at once.

<a id="parts"></a>
**Any file can be saved, and videos and sounds play** (`GET /api/remote/ID/raw?path=…`, with `&save` to save it). The server asks pi for one piece after the other, of at most 4 MB: `give {id, to, path, from, most, load}`. pi brings the bytes to
`TO` as it does a picture, then says `ack {ok, part: {n, size, v, last, type}}`: how many there were, how long the file is, which state of it, whether that was the end, and what plays (`type`, only for videos and sounds). So a file may be of any
size, and only one or two pieces are ever in the server's memory, none on its disk. A player asks for parts (`Range`) and gets one piece each time, so it can jump. If the file changes under way (`v`), a download breaks off, as it would be half
the one and half the other. Whoever signs out, or whose session goes offline, gets no more pieces.
- **Files that are there to hold secrets** aren't given, as they aren't shown. In a text the secrets that are found are replaced by `[hidden]`, and every other byte stays as it is. pi keeps the state of such a text under `load`, a word of the
  server's for one download, and its length is only known at the end (no `size`). In other files (a program, a zip) nothing is looked for.
- **The player** is Video.js 10 (`web/ui/src/files/Player.tsx`), for a chat's files too, and is only loaded when there's something to play. What plays depends on the browser: if it can't, the page says so and offers the download.
- **A package before 1.30.0** has none of it. The page offers no download then for what it can't show, and says that an update is needed.

**Limits:** a message 256 KB; what the owner sends 64,000 characters; 10 live sessions a person; about 1 MB/s and 100 messages/s
each, with more in short bursts (snapshots that were asked for don't count); a snapshot 3 MB, the newest items (`more`: earlier
ones were left out). Over it, the server says `no` with `limit`. A page that can't keep up gets a new snapshot. Texts that are
too long are cut, unknown fields and wrong items left out.

**Before the `hello`:** at most 20 connections of one address and 200 of all wait for it. One more of the same address gets 503; over 200 the
oldest is dropped, so strangers can't keep others out. A WebSocket with an `Origin` that isn't ours gets 403: Node and Bun send none,
browsers always do.

**Coming back:** pi tries again after 1, 2, 4 … 30 s, with some chance in it, and starts with `hello`. The server then asks for each open
page again, and the page replaces what it has: no gap, nothing twice. A command that was on its way fails with a message.

<a id="server"></a>
**How the server is doing** stands in pi's own line below the editor as long as one of HIC's models is chosen, with remote control or without:

    ~/shop (main) | RC ON: Fix the login (32ms)    62 tok/s  450 W  78°C  ▌▌▌▌ 1/4 slots
    ↑156k ↓9.8k 18.7%/200k (auto)                                Example Nano • high

- **Slots:** one mark for each, as so many requests can be written at once, then all requests there, running or waiting, and the slots. Those in use are green, the others gray. With none free they are yellow.
  Requests that have to take turns are red, from the left, and `(time slicing)` stands behind them. That can be so while slots are free, as not every slot is large enough for a long conversation:
  `3/4 slots (time slicing)`. The queue itself says how many wait (`waiting`: `Turns.slicing` in `node-queue.ts`); it counts once it has lasted a second, and is still said 3 s afterwards. With more requests than slots those beyond
  count as well, also when they reached the node without this server. More than 8 slots are only counted.
- **Power and heat:** what the node draws from the wall ([electricity.md](electricity.md)), and the hottest of what its graphics cards say of themselves: memory, hotspot, edge.
  The temperature is orange above 85 °C and red above 90 °C.
- **Speed:** how fast one reply is written there, whoever it's for: the average of the last half second, without waiting and reading, and `0` when nothing is written (`web/server/src/pace.ts`).
  The node says its tokens only at the end of a part, so until then they are reckoned from the characters.
- **No replies:** instead of all that it's `model offline` in red or `model starting` in yellow (`state`).
- They are the numbers of the node that this person's requests are at, else of the one that the next would go to. Which one that is isn't said, nor whose the requests are or what they cost.
  With a model from elsewhere they say nothing about this session, so they aren't shown.
- **With remote control,** they come as `server` over the same connection. **Without,** pi asks for them with its key: `GET /v1/remote/load` (SSE) sends the same as `event: server`, for as long as the key works. It's open
  only in the terminal, while one of HIC's models is chosen and the session has no connection by remote control, once for each pi. It isn't a request to a model: it takes no slot and stands in no usage list. A person can have 20 of them.
  When it breaks off, pi tries again after 1, 2, 4 … 60 s; a server that doesn't know it isn't asked again before pi starts anew.
- Both are told in the same round (`load.ts`), at once when something changed: a request begins, ends or starts to wait, or the node says another power or heat, which it does up to 10 times a second
  ([electricity.md](electricity.md)). That is 10 times a second at most, and nothing without a change, only every 20 s that all is as before. Each figure is the average of about the last 0.2 s: while a prompt is read, the
  card's power jumps by 60 W and more from one sample to the next. The power is the average of the last 2 s on top of that, so a new load is fully there after about 2 s. It's in steps of 10 W; it and the temperature change only when they're clearly others. After 45 s without a word, or 5 s without a connection, nothing is shown, and never an error. The package takes only whole numbers that can be right.
- **Numbers glide** to their new value in about half a second (`remote/pi/hic-core/src/glide.ts`), drawn at most 30 times a second and only while one moves. So does the time that HIC takes to answer, and in `/ps` the tokens
  of subagents at work. The first value, and one after a break, is there at once. Slots and requests don't glide: there is no half request.
- **Narrow:** first `(time slicing)` goes, then `slots`, the speed, the temperature, the power, how far HIC is, the end of the title, the beginning of the folder, and the marks. `RC ON` is always there.
- **On the page** it's the line above the reply box (`web/ui/src/remote/StateLine.tsx`), with signs more than words: the slots are only their marks, the context is a ring with its percentage. A click or tap on the line says all of it in words.
- **HIC's models have their names** in the second line instead of their ids, as in pi's own list.
- pi has no way for a package to write there. So the package changes what pi's own footer draws, and takes that back when the session ends or the package is loaded again (`remote/pi/hic-core/src/footer.ts`). A line that
  isn't as expected stays as pi wrote it. If that is the first one, or another extension has its own footer there, all of it is a status after the others: `● RC ON: Fix the login (32ms)  450 W  78°C  ▌▌▌▌ 1/4 slots`.

## The page and the server

`GET /api/remote` (rows and which are live), `GET /api/remote/stream` (SSE: rows as they change), `GET /api/remote/:id/stream` (SSE:
`snap`, `item`, `add`, `state`, `programs`, `agents`, `jobs`, `commands`, `facts`, `server`, `replies`, `gone`), `GET /api/remote/:id/output?program=ID` (SSE: `out`, `gone`), `GET /api/remote/:id/agent?agent=ID` (SSE: `agent`, `gone`), `GET /api/remote/:id/file?path=PATH` (SSE: `file`, `gone`), `GET /api/remote/:id/tree` (SSE: `tree`, `folders`, `gone`), `GET /api/remote/:id/picture?path=PATH` or `?item=ITEM&n=N`, `POST /api/remote/:id/{send,answer,stop,interrupt,end,tell,name,off,tree,find}`, `DELETE /api/remote/:id`
(an offline row), `DELETE /api/remote/devices/:id` (its offline rows). `DELETE /v1/remote/device?id=ID` with the key and the id pi gave in
`hello`: when HIC is removed from a computer. Its sessions end, its rows go.

- **A row:** `id`, `name`, `folder`, `device {id, name, os, new}`, `live`, `seenAt`, and while live `state`, `since`, `ended`, `model`, `level`,
  `context`, `replies`, `running` (else null; `running` is null for a package before 1.4.0). The device's id is the server's own, not pi's. It's `new`
  when this person's HIC sees it for the first time, for a day. A session's page is `/code/ROW`.
- **The rows' stream** begins with `rows {rows}`, which replaces all, then `row {row}` (new or changed) and `removed {id}`.
- **A session's stream** begins with `state`, `facts`, `replies`; 409 while it's offline. The data are the fields of pi's messages, without
  `t` and `to`. `snap` with `n: 0` starts over. `gone {why}`: `lost` (the stream stays, and goes on with a new `snap` when pi is back) or
  `off`, `closed`, `removed` (the stream ends).
- **How the server is doing** comes as `server`, with the fields that [pi gets](#server), when something changed: to an open page of a live session, as long as pi says that its model is one of HIC's (`own`; a package before
  1.19.0 doesn't, so nothing is shown). The line above the reply box has it between the model and the context, in the same order and with the same colors as pi's (`StateLine.tsx`, `ServerLoad.tsx`): `450 W  78°C`, a bar
  for each slot, `1/4 slots`. What the bars mean is there in words, too. As these are the numbers of the whole server, they are only there while pi or one of its subagents is at work; that the model is offline or starting is always said. Power and temperature glide, drawn at most 30 times a second too, but not for those who want less motion. Where there's little room it gets shorter in the same order, then the model's name does.
  At the right end is how full the context is: the bar is blue, yellow from 75% on and red from 90% on; on a phone, without the bar, the numbers are yellow or red.
- **The output of a command** is a stream of its own, so it ends with whoever looks: closing the page or the panel is enough. It also ends when pi's connection breaks
  off; the page asks again. Nothing of it or of the list is kept here: the server only knows how many run, while the session is live.
- **The steps of a subagent** are such a stream too, where each `agent {items, cut}` replaces what was there. That of a workflow has `tree` and `treeCut` too.
- **A tree's stream** begins with `tree {id}` and the session's own folder; then come `folders {folders}`, as from pi. `tree {tree: ID, open}` says which others are open, all of them each time, and is answered at once. After a break
  there's a new id. `find {words}` gives `{hits, more}`, and is called off when the page ends the request. It's a POST so that no name stands in an address, which others on the way may write down.
- **The other POSTs** answer once pi has: `send {text}`, `answer {item, choice}` or
  `{item, text}`, `stop {}`, `end {program}` or `end {agent}` (once that command or subagent has ended), `tell {agent, text}`, `name {name}`, `off {}` give `{ok: true}` (with `ran: true` for a slash command), or an error whose message is for people (409 refused or offline, 403 replies aren't
  allowed, 429 too many, 504 pi didn't answer).

**Questions that can't be seen whole:** the server sets `there` too, and takes away options and input, when its own limits, or characters that
nobody sees or that turn the direction around, changed something in title, text or options. It refuses an answer to such a question itself.
The page shows what there is and says where to answer.

**What pi can refuse a command with** besides the words above: `model` (none is chosen in pi) `busy` (too many messages wait there), and for commands `inpi`, `small`, `making`, `level`, `nomodel`, `nokey`, `noname`, `failed`. The page
gets a sentence of ours for each; a word we don't know is "pi didn't take this."

To try it without pi: `web/dev/fake-pi.ts` plays sessions through the real protocol (`--no-tree`: like a package before 1.14.0, `--no-steer`: like one whose subagents can't be written to, `--no-ready`: like one whose subagents don't stay ready). `--only ready` has one that is ready, one that is done and one that hasn't read a message. `--only messages` has some that ask each other.

A row that is offline is gray, can't be opened, and can be removed.

## In pi's list of sessions

A session that had remote control has a mark in its name since 1.23.1: `Shop (remote 01234567-89ab)`. pi's list (`pi -r`, `/resume`) shows only names, and is drawn before packages are loaded, so the mark is in the name itself. It stays when remote control ends. With
the id, `pi --session 01234567-89ab` opens it. A session without a name has its first words there instead. HIC and the line below pi's input show the name without the mark (`named.ts`). A session that had remote control before 1.23.1 gets it once it's on again.

## The package

In `<agent folder>/hic-core/` (`~/.pi/agent`, or `PI_CODING_AGENT_DIR`), entered in pi's `settings.json` as a local package. Since 1.22.0 it's only the base: background commands, subagents, scheduled jobs, the to-do list, artifacts
and notifications are packages beside it (`hic-background-tasks`, `hic-subagents`, `hic-cron`, `hic-todos`, `hic-artifacts`, `hic-notify`), each with an entry of its own, which a person [chooses](api.md#9-coding-agents-pi-and-opencode).
All have the same version. The base works without them; they do nothing without it. The setup script puts
`hic.json` beside its files: `{"provider": "HOST", "address": "https://HOST"}`. The key stays in pi's `auth.json`; it's only used if the
provider's address in `models.json` is that of `hic.json`. The script gets the files from `/connect-pi.txt`: all of them in one text,
fixed when the server is built (`web/server/src/connect/pi-package.ts`), and checks its SHA-256, which it brings along. pi has the
package once, so it follows one server; the script of another one says so before it takes its place.

`<agent folder>/hic/state.json` has the computer's id and which sessions have remote control, and stays when the files are replaced. The id holds only on the computer it was made on: beside it
is a hash of what tells the machine from others (host name, home folder and machine id; on a Mac, whose host name changes, the hardware),
which is never sent. On another one the file gives a new id. Files: `remote/pi/hic-core/README.md`.

**Before 1.25.0** the packages were called `hic`, `hic-background` and `hic-agents`, and before 1.22.0 all was in `hic`. An update puts the new folders beside the old ones, changes pi's settings in one step, and only then takes the
old folders away: whatever happens in between, pi loads either all of the old ones or all of the new ones. `state.json` stays where it was, so a pi that is still open with the old package and a new one share it. For such a pi a small `hic/package.json` and `hic/hic.json` stay too: without them it would take HIC for removed. pi doesn't load them, and `hic-core` deletes them after three days.

After `/reload` remote control goes on, and also when the session is opened again (`pi -r`, `pi -c`, `/resume`): `state.json` has the ids of the last 200,
with the server and the person. Turned off in pi or on the page it's forgotten, and with the key of someone else it doesn't go on. `/new` takes
it along to the new session; in one that begins otherwise (`/fork`, pi started anew) it's never on by itself. What was done from HIC is marked in the
conversation with entries of type `hic`, which the model doesn't get. Slash commands from HIC work as if they were typed in pi ([which](#slash-commands)).

**Requests to HIC's models** go out with only what's new in the conversation, packed, with remote control or without
([api.md](api.md#10-sending-only-whats-new)). The package registers HIC's provider again, with pi's own implementation of OpenAI's format and a
`fetch` below it; models, key and everything else stay as `models.json` and `auth.json` have them. It remembers names of conversations (hashes),
not what is in them. Whatever it doesn't expect goes out the way pi wrote it. To look for a fault: `"threads": false` in `state.json`.

**Notifications** come from the `state` of a session with remote control, when pi asks or stopped with an error and nobody looks: "pi needs your answer". The server passes on nothing of what the
session contains for that, and by default not even its name. The tools `notify` and `notification_settings` are for pi's agent, with remote control or without: [notifications.md](notifications.md). They're in `hic-notify`; the ones for a question and an error come without it.

**The tool `artifact`** (`hic-artifacts`) lets pi publish a file of the session's folder to the person's artifacts in HIC, list them and get one, with remote control
or without. It's there once pi has HIC's key. What it can't do and what it hides: [artifacts.md](artifacts.md#safety).

`/hic remove`, or `node <package>/remove.mjs --plan` and `--yes`: takes out the entries of the package and its extras, the provider, the key, the default model
if it's HIC's, choices for its models, copies of `auth.json` with a key that the setup script made (unless they're to be kept), the
computer's id and the package's files; `--plugin` only the packages. A file with comments is left as it is, with what to do.
A folder outside of pi's own isn't deleted, nor files in it that aren't ours; of a link only the link goes, whatever is behind it.

### When HIC is away

When HIC restarts, for an update most of the time, can't be reached for a while, or the model is offline, pi waits and goes on by itself, however long it takes. Since 1.28.0 (for the model, and without a limit, since 1.29.0); `remote/pi/hic-core/src/outage.ts`, and `web/server/src/leave.ts` for the server.

- **When it counts as away:** no connection, one that broke off in the middle of an answer, 502, 503, 504 or 520 to 530 without a `code` of ours (from a proxy or tunnel before HIC), or the code `server_restarting`. And the model: `model_unavailable`, `model_loading`, and `cut_off` (its node went away in the middle of an answer). All other errors
  stay as they are and come at once: a wrong key, limits, a conversation that is too long, and `engine_error`.
- **How it waits:** it asks `/healthz` at once, then after 1, 2 and 3 s, then every 5 s, and after 10 minutes every 30 s. For a model it asks `GET /v1/models/ID` with the key of the request, until `available` is true (the server then asks an offline node anew, every 4 s at most); if the model was removed or the key is refused, the request is sent, as its own error says it best. Once it's back the request is sent again. An answer that had begun is written anew in the same place, so
  the model sees nothing of it, and none of pi's own tries are used up. While HIC answers there's no extra request and no delay.
- **One wait for all:** the requests of subagents, scheduled jobs, monitors and workflows go through the same place, so one asks and all wait for it. Stop, or Esc, ends it at once for whoever is stopped. Only requests to HIC's models are held, never those of other providers.
- **What is seen:** one line in the conversation, in pi and on the page, that changes: "HIC is restarting, waiting…" if HIC said so, else "HIC can't be reached, waiting…", then "HIC was back after 14 s". For a model: "The model is offline, waiting…" and "The model was back after 36 min". Away again within 30 s is still the same line. It's an entry of type `hic`, which the model doesn't get. While HIC is
  away the page has no news of pi; once both are connected again it has the line and the rest. In print mode the line goes to standard error. If only the one connection broke and HIC is there, the request is sent again without a word, twice at most.
- **A step that was being written** when it broke off (a command, a file): pi has shown it already, so that answer ends with "Connection lost while this was written: pi asks HIC for it again" once HIC is back, and pi's own way to try again takes over. The step hasn't run.
- **There is no time limit,** as subagents and workflows would lose what they know. They stay where they are and go on. pi has to stay open: closing it ends them, as always. If it took more than 10 minutes, a notification says that pi goes on (with `hic-notify`). Only `pi -p` and JSON mode stop after 10 minutes with an error, as a script may wait for them.
- **The server** says `restarting` to every connected pi when it gets SIGTERM, answers `/healthz` with 503 `{"status": "restarting"}`, and takes no new requests for answers (503 `server_restarting`, or a sentence in the chat). Requests that nothing was written for yet end at once;
  answers being written have 6 s to come to their end, then those of other programs end with an error event of the same code. So a stop takes up to about 8 s; `stop_grace_period` in the compose files is 15 s. An answer in a chat that isn't done by then is "Interrupted", as before.

What pi's tools ask HIC for themselves (artifacts, notifications) isn't held: such a step fails with its own words, and the model can do it again.

### To-do list

For work with three or more steps the model keeps a to-do list with the tool `todo_write` (`remote/pi/hic-todos/src/todo.ts`). Each call gives the whole list: `todos [{content, activeForm, status, reason}]`, with `pending`, `in_progress`,
`blocked` or `completed`, at most 50 items. A blocked item has to say in `reason` what it waits for, such as an answer from the user; the model sets it and takes it away again. The list is in the `details` of the tool's results, so in pi's session file and nowhere else: after `/reload`, `/tree` and `pi -r` it's the one that the branch ends with, and it stays when the
conversation is summarized.

**When it begins anew.** The list is for the work the model is at: finished items stay while that goes on, and the next piece of work begins with a new list that only takes along what is still open. That is a recommendation in the tool's description, and the user's word goes first,
also in `AGENTS.md` ("keep one long list"). When new items come to three or more that were finished before, the result says so once more. Nothing is taken out by itself, except when all of it is done and the user goes on.

**Reminders.** Only the model sees them. They are messages of their own (`custom_message` with `display: false`), added after everything that is there, so what the model server has read already stays valid:

- 10 steps without a change to the list while something in it is open: a reminder with the list as it stands, and again every 10 steps.
- After the conversation was summarized: the list, with the next step.
- Before pi hands back to the user with open items (`agent_before_settle`): it's asked once for each state of the list to finish them or to correct the list. Not if it only talked, was stopped, or still has subagents at work, and not if an item is blocked and none is in progress: then the list says why it stops.
- With the first step after the user's next message, if an item is blocked: whether it can go on now.

**What people see.** In the terminal, above the input: how far it is and up to four items around the current one. On the page a line on top of the reply box (`TodoStrip.tsx`), above what runs in the background: how much is done, what
pi is at, and unfolded all of it. A blocked item has a "!" with its reason, which is also in the line when nothing is in progress; when pi has stopped and no subagent works, the item in progress has a pause sign instead of the one that turns. Once everything is done it goes after two seconds, unless it's unfolded; in the terminal it's one line until the user's next message. In the conversation each change is a step: "Wrote a to-do list", "Done: Add a test", "Blocked: Waiting for your choice".

## How it looks in a terminal

For the package and the setup script. The aim is that it feels like a part of pi, not like an advert in it.

- **In pi only the theme's colors,** by name, so it's right in every theme: `accent` for the one thing to act on or look at (the chosen
  row), `text` for what is said, `muted` for what explains, `dim` for keys and paths, `success` only for done and a good connection,
  `warning` only for "not now" or "slow", `error` only for "didn't work" or "not connected". The setup script has the same roles with its own accent.
- **One accent at a time.** If two things in a block have the accent, one is wrong. Bold only for a title.
- **Never by color alone:** `●` live, `○` not connected, `✓` done, `✗` failed. The chosen row has `→` in pi, as in its own lists, and
  `›` in the setup script, where a green `✓` is what is picked and `○` what isn't. All of it reads well without colors. (pi itself doesn't know `NO_COLOR`.)
- **One left edge.** Marks in the first column, text two further; what belongs to a line stands under its text. An empty line between
  blocks, none within. Values that belong together stand under each other. No boxes and no lines but those pi draws around its dialogs.
- **Short.** Sentence case, no exclamation marks, no emoji, no "·". At most 72 columns of text; at 60 it breaks well, at 40 it still reads.
  A block has at most 6 lines, but for the list of what is removed. What can be left out is left out: first what is dim.
- **Who can do what is said:** whose HIC it is from the start (`…, for NAME`), and there and in `/hic` that whoever is signed in there as
  that person can then use pi here.
- **Quiet.** Nothing moves or blinks. The status line is a few words and changes only when something is different. Nothing is printed into the
  conversation that the next message makes worthless: what passes is a widget or a status, and goes.
- **The server's numbers** are quiet: `muted` and `dim`. Only the marks have `success`, `warning` and `error`, and they say nothing that the numbers don't.
- **Nothing jumps.** What changes stands at the end of its line. Behind pi's folder stands `RC ON: Session name (32ms)`, in place of the name; without one of its own a
  session has its folder's. `RC ON` is green: good. Yellow: 300 ms or more, `(no answer)`, or `RC CONNECTING`. Red: `RC OFFLINE`, after 30 s
  without a connection; it goes on trying. Where it's a status it has a mark: `●`, or `○` when not connected.
- **In the conversation** there's only what happened: `From HIC:` above a message, `Answered from HIC: …`, `Stopped from HIC`, `HIC was back after 14 s`, in `muted`. The
  colon ties it to what follows, as pi puts an empty line between.
- **Dialogs** have pi's line above and below, a bold title in `text`, then what there is to know, then the choices. Names on the left, values
  under each other; where that's too narrow a value goes under its name. The end names the keys, in `dim`, the way pi does it.
