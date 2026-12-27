# inference-v1

A small self-hosted inference platform: compute nodes plus a central web UI / API.

## Local tickets

- Ticket prefix: `INF` (`INF-1`, `INF-2`, ...). Tickets live in `.local_tickets/` (gitignored).

## Layout

- `node/`: the compute node, Go, standard library only. `go test ./...` runs against a fake engine; no GPU needed.
- `docs/`, `spec/`: the node API contract (Markdown and OpenAPI 3.1) and how to run the node.
- `deploy/`: the systemd units: the node, its second watchdog, the web fetcher (the optional web proxy, INF-4), and the web app's daily backup (`docs/web-backups.md`).
- `web/`: the web app: `server/` (Bun, TypeScript, SQLite) with the chat, accounts, usage, nodes and the outside API at `/v1` (`docs/api.md`), and `ui/` (React). `convert/` is the container that reads documents, in Go (`docs/web-documents.md`; `web/convert/try/try.sh` tries it, needs Docker). `python/` is the closed container that runs Python for the chat (`docs/python.md`; `web/scripts/web.sh test-python` tries to get out of it, needs Docker). `voice/` is the one that reads answers aloud (`docs/read-aloud.md`; `web/scripts/web.sh test-voice`, needs Docker on ARM). The model can also look into one's other chats, but only when they allow it (`docs/chat-search.md`). It can ask the person a question, or where they are (`docs/asking.md`). Artifacts are texts a person keeps, from any chat or pi session, with versions (`docs/artifacts.md`). The maps in answers are drawn from files on the server, and the model looks up places in a list made from them (`docs/maps.md`). How much electricity is used, by whom, and what it costs: `docs/electricity.md`. What the model can look up about its own tools is in `server/src/tool-docs/`, one page for each topic: a new or changed tool needs its line and page there. The guides for teaching, research, writing and making are there too, and what people come with, in the prompt of every request, is in `server/src/purposes.ts`. What people and models can look up about HIC itself is in `remote/pi/hic-core/skills/hic-knowledge/`, for the chat and for pi: change it together with what it describes, then `bun remote/pi/test/knowledge.ts`. `dev/` holds the mock node. Tests and builds run in Docker (`web/Dockerfile`, targets `test` and `ui-test`), or quicker with `web/scripts/check.sh` (needs Bun, about a minute); no GPU needed.
- `remote/pi/`: the packages for pi, in TypeScript without a build (`cd remote/pi && bun test`): the base `hic-core/` and the extras `hic-background-tasks/`, `hic-subagents/`, `hic-cron/` (`docs/scheduled-jobs.md`), `hic-todos/`, `hic-artifacts/`, `hic-notify/`, all with one version. A new file must be named in `OURS` of `hic-core/src/remove.ts`, a deleted or renamed one in `GONE` of `web/server/src/connect/pi-package.ts`. Its subagents (`helpers` in the code): `docs/subagents.md`. Scripts that run several of them in steps: `docs/workflows.md`.
- How people sign in to the web app, with a password or with Google and a list: `docs/web-sign-in.md`.
- The web app runs on the central server: `web/scripts/sync-to-central.sh` copies it there, `web/scripts/web.sh` starts and stops dev or prod, never both at once.
- The engine lives in its own repo, `strata-7900xtx-oculink`, with tags like `2026.12.2-nemochonk`. It isn't part of this repo.
- `.experiments/` (gitignored) holds engine builds, runs, the journal and the serving notes.
