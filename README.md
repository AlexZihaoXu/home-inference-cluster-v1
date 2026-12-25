# Home Inference Cluster v1

HIC for short: a small self-hosted inference platform.

- **`node/`**: the compute node (Go, standard library only). It runs one inference engine on a GPU machine
  behind an adapter (today: the Strata NemoChonk engine), and serves an OpenAI-compatible chat API, machine
  stats, and admin control (start/stop/restart, settings with rollback, logs, audit), with a temperature and
  memory watchdog.
- **`web/`**: the web UI and the API for other programs (Bun, React, SQLite). It keeps the list of nodes, picks one for
  each reply, and has accounts, usage and API keys.

Docs: [`docs/node-api.md`](docs/node-api.md) (the node contract), [`spec/node.openapi.yaml`](spec/node.openapi.yaml)
(OpenAPI 3.1), [`docs/web-nodes.md`](docs/web-nodes.md) (nodes in the web UI: choosing one, keys, configuring),
[`docs/web-backups.md`](docs/web-backups.md) (the web app's daily backup, and how to put one back),
[`docs/python.md`](docs/python.md) (Python for the chat, and how it's closed off),
[`docs/read-aloud.md`](docs/read-aloud.md) (reading answers aloud),
[`docs/api.md`](docs/api.md) (using the models from other programs: an OpenAI-compatible API with personal keys).

## Node quick start

```sh
cd node
go build -o inference-node ./cmd/node            # CGO_ENABLED=0 GOARCH=arm64 also works
./inference-node keygen                           # prints two keys once, and their config entries
mkdir -p ~/.config/inference-node
cp config.example.json ~/.config/inference-node/config.json
chmod 600 ~/.config/inference-node/config.json   # then edit: keys, engine binary, model path
./inference-node serve
```

Tests: `go test ./...` (uses a fake engine; no GPU needed).

In production the node runs as a systemd service: see [`docs/running-the-node.md`](docs/running-the-node.md).

## Licence

MIT, see [`LICENSE`](LICENSE). Some parts come from others and keep their own licences: [`web/server/NOTICE`](web/server/NOTICE),
[`web/ui/src/components/ai-elements/LICENSE`](web/ui/src/components/ai-elements/LICENSE) and
[`web/ui/src/components/icons/LICENSE`](web/ui/src/components/icons/LICENSE).
