---
name: background-commands
description: How to run dev servers, watchers, long builds and tests in the background with bash, how to be told of errors or changes with monitor and who looks at them first (branch, fresh, direct), and what to do when a command hangs or timed out.
---

# Commands in the background

## Which way

- **It ends within 2 minutes:** plain `bash`.
- **It keeps running** (dev server, watcher) **or takes minutes:** `bash` with `run_in_background`. You get an id, a log file, and a message when it ends.
- **You need to know when it's ready:** add `notify_on` with a pattern for what it writes then.
- **You need to know each time something happens** (errors of a dev server, a file or a page that changes): `monitor`.

```json
{ "command": "npm run dev", "run_in_background": true, "notify_on": "Local:|error" }
```

```json
{ "command": "npm test", "run_in_background": true }
```

After the start go on with something else, or end your turn: a message wakes you. Don't use `sleep`, and don't read the log again and again.

To wait for something else, start a command that ends when it's there:

```json
{ "command": "until curl -sf localhost:3000/health; do sleep 1; done", "run_in_background": true, "timeout": 120 }
```

## Each time something happens

On a command that runs in the background, each new line that matches:

```json
{ "task": "bg-1", "pattern": "error|failed|exception" }
```

Or a command of its own. Each line it writes counts, so it writes only what is new, and it sleeps in between:

```json
{ "command": "old=; while true; do new=$(git ls-remote origin main); [ \"$new\" != \"$old\" ] && echo \"main: $new\"; old=$new; sleep 60; done", "minutes": 120 }
```

If `monitor` has the field `where`, a branch of you looks at new lines beside this conversation, and you only hear of what matters. For lines that come often take a new agent, `"where": "fresh"`, with a `prompt`. For a few that all matter, `"where": "direct"`. **Read `monitor.md` beside this file first:** which to take, how to write the prompt, and how a look ends.

- `pattern` and `notify_on` are regular expressions as in JavaScript, for one line at a time, upper and lower case ignored: `\d+ failed`, `^error`. Put `\` before signs that are meant as text: `main\(\)`. Name what a failure looks like too, or a crash is silent.
- Many lines come as a summary: each kind of line, how often it came, and an example, less and less often while it goes on. All lines are in the file that the message names, with their time. Search in it: `tail -n 50 FILE`, `grep -i "timeout" FILE | tail`.
- `every` is the least time between two looks or messages, in seconds, for example 600.
- With `tail -n 0 -f LOG | grep`, use `grep --line-buffered`.
- After 30 minutes it ends, unless `minutes` says more. You are told.

## Its output

The log is a file. Read its end or search in it: `tail -n 50 LOG`, `grep -n -i error LOG`.

## "Timed out: still running"

A normal command that takes too long goes on in the background. It has NOT finished. First find out if it hangs:

- The last line is a question, or a prompt like `(y/n)` or `password:`: it hangs, as nobody can type into it. Stop it and use a flag such as `--yes`, `-y`, `CI=1` or `--no-input`.
- It has written nothing at all: look at what it does, for example `ps` or the files it makes.
- New lines keep coming: it's working. Leave it.

Stop one with `task_stop`:

```json
{ "id": "bg-3" }
```

## Mistakes

- Starting it a second time. The first still runs and has the port or the lock.
- Going on as if it had finished: no build before the install has ended.
- `&`, `nohup`, `disown` in the command. Use `run_in_background`, without them.
- A server that isn't needed any more is still running. Stop it.

They all end when pi closes. At most 8 run at a time. On Windows a program can't be asked to end, so `task_stop` ends it at once.
