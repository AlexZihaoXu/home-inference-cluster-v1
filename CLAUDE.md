# inference-v1

A small self-hosted inference platform: compute nodes plus a central web UI / API.

## Local tickets

- Ticket prefix: `INF` (`INF-1`, `INF-2`, ...). Tickets live in `.local_tickets/` (gitignored).

## Layout

- `node/`: the compute node, Go, standard library only. `go test ./...` runs against a fake engine; no GPU needed.
- `docs/`, `spec/`: the node API contract (Markdown and OpenAPI 3.1) and how to run the node.
- `deploy/`: the systemd units: the node, and the web fetcher (the optional web proxy, INF-4).
- The web UI / outside API isn't built yet.
- The engine lives in its own repo, `strata-7900xtx-oculink`, with tags like `2026.12.1-nemochonk`. It isn't part of this repo.
- `.experiments/` (gitignored) holds engine builds, runs, the journal and the serving notes.
