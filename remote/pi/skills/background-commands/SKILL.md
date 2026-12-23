---
name: background-commands
description: How to run dev servers, watchers, long builds and tests in the background with bash, and what to do when a command hangs or timed out.
---

# Commands in the background

## Which way

- **It ends within 2 minutes:** plain `bash`.
- **It keeps running** (dev server, watcher) **or takes minutes:** `bash` with `run_in_background`. You get an id, a log file, and a message when it ends.
- **You need to know when it's ready:** add `notify_on` with a text that it writes then.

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
