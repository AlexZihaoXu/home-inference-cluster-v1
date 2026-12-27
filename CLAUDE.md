# inference-v1

A small self-hosted inference platform: compute nodes plus a central web UI / API.

## Local tickets

- Ticket prefix: `INF` (`INF-1`, `INF-2`, ...). Tickets live in `.local_tickets/` (gitignored).

## Recurring jobs

Claude can look after this project by itself with two jobs. They cost tokens at every run, so each person decides, and nothing runs without a yes. What each job does, step by step: `docs/claude-jobs.md`.

- **Security scan**, every 24 hours: look for vulnerabilities and supply-chain attacks that affect what this project uses, and patch what needs it.
- **Engine watch**, every 32 hours (with the skill `engine-optimization`): look for new versions of the engine in use and for new engines that suit the graphics card, check that they are safe, try them when nobody is using the model, and upgrade when it's worth it.

**The choice** is kept in `.claude_preferences/jobs.json`, in the main checkout (gitignored, so a fresh clone doesn't have it; in a worktree, look in the main checkout):

```json
{
  "version": 1,
  "asked_on": "2027-01-15",
  "security_scan": { "enabled": true, "every_hours": 24, "apply": "without_asking" },
  "engine_watch": { "enabled": false, "every_hours": 32, "apply": "ask_first" },
  "engine_tracker": { "enabled": true }
}
```

`apply` is `without_asking` (patch or upgrade, then tell) or `ask_first` (only report, and wait for a yes). `engine_tracker` is the page that shows how work on an engine is going; it's on unless it says `false` here, and needs no question.

- **No such file, and a person is there to answer:** ask once, early in the first conversation: which of the two jobs they want, and whether Claude may apply what it finds without asking. Say that each run costs tokens. If they came with a task, do that first and ask at the end. Then write the file, also when the answer is no, and set up the schedules that were chosen.
- **No such file, and nobody is there** (a subagent, a scheduled run, a script): don't ask, don't write the file, don't set anything up.
- **The file is there:** follow it and don't ask again. When the person changes their mind, change the file and the schedules together.

## Layout

- `node/`: the compute node, Go, standard library only. `go test ./...` runs against a fake engine; no GPU needed.
- `docs/`, `spec/`: the node API contract (Markdown and OpenAPI 3.1) and how to run the node.
- `deploy/`: the systemd units: the node, its second watchdog, the web fetcher (the optional web proxy, INF-4), and the web app's daily backup (`docs/web-backups.md`).
- `web/`: the web app: `server/` (Bun, TypeScript, SQLite) with the chat, accounts, usage, nodes and the outside API at `/v1` (`docs/api.md`), and `ui/` (React). `convert/` is the container that reads documents, in Go (`docs/web-documents.md`; `web/convert/try/try.sh` tries it, needs Docker). `python/` is the closed container that runs Python for the chat (`docs/python.md`; `web/scripts/web.sh test-python` tries to get out of it, needs Docker). `voice/` is the one that reads answers aloud (`docs/read-aloud.md`; `web/scripts/web.sh test-voice`, needs Docker on ARM). The model can also look into one's other chats, but only when they allow it (`docs/chat-search.md`). It can ask the person a question, or where they are (`docs/asking.md`). Artifacts are texts a person keeps, from any chat or pi session, with versions (`docs/artifacts.md`). The maps in answers are drawn from files on the server, and the model looks up places in a list made from them (`docs/maps.md`). How much electricity is used, by whom, and what it costs: `docs/electricity.md`. What the model can look up about its own tools is in `server/src/tool-docs/`, one page for each topic: a new or changed tool needs its line and page there. The guides for teaching, research, writing and making are there too, and what people come with, in the prompt of every request, is in `server/src/purposes.ts`. What people and models can look up about HIC itself is in `remote/pi/hic-core/skills/hic-knowledge/`, for the chat and for pi: change it together with what it describes, then `bun remote/pi/test/knowledge.ts`. `dev/` holds the mock node. Tests and builds run in Docker (`web/Dockerfile`, targets `test` and `ui-test`), or quicker with `web/scripts/check.sh` (needs Bun, about a minute); no GPU needed.
- `remote/pi/`: the packages for pi, in TypeScript without a build (`cd remote/pi && bun test`): the base `hic-core/` and the extras `hic-background-tasks/`, `hic-subagents/`, `hic-cron/` (`docs/scheduled-jobs.md`), `hic-todos/`, `hic-artifacts/`, `hic-notify/`, all with one version. A new file must be named in `OURS` of `hic-core/src/remove.ts`, a deleted or renamed one in `GONE` of `web/server/src/connect/pi-package.ts`. Its subagents (`helpers` in the code): `docs/subagents.md`. Scripts that run several of them in steps: `docs/workflows.md`.
- How people sign in to the web app, with a password or with Google and a list: `docs/web-sign-in.md`.
- The web app runs on the central server: `web/scripts/sync-to-central.sh` copies it there, `web/scripts/web.sh` starts and stops dev or prod, never both at once.
- How an engine is made fast on one machine: the skill `.claude/skills/engine-optimization/`, with the cases it comes from and a benchmark for any engine. The engine lives in its own repo, `strata-7900xtx-oculink`, with tags like `2026.12.2-nemochonk`. It isn't part of this repo.
- `.experiments/` (gitignored) holds engine builds, runs, the journal and the serving notes.
