# Running the node

The node is meant to run as a **systemd service** (the chosen way). The unit is
[`deploy/inference-node.service`](../deploy/inference-node.service).

Why a service and not a plain program:

- **GPU access without group changes.** The engine needs `/dev/kfd` and `/dev/dri/renderD*`. The unit grants
  `render` and `video` to the service only (`SupplementaryGroups=`), so the login account doesn't need them.
- **One memory cap** for node and engine together (`MemoryMax=`, no swap), plus unlimited locked memory, which the
  engine uses for its pinned experts.
- **Sandbox.** The service can read the system and home (models, engine binary) but write only to its state
  directory.
- **Starts on boot** and restarts the node if it crashes. The engine stops with the node.

## Install

```sh
cd node
CGO_ENABLED=0 go build -o inference-node ./cmd/node
sudo install -m 0755 inference-node /usr/local/bin/inference-node

./inference-node keygen                     # prints two keys once, and their config entries
sudo install -d -m 0750 -o NODE_USER /etc/inference-node
sudo install -m 0600 -o NODE_USER config.example.json /etc/inference-node/config.json
# edit /etc/inference-node/config.json: keys, engine binary, model path, and
#   "state_dir": "/var/lib/inference-node", "engine": { "ckpt_dir": "/var/lib/inference-node/ckpt", ... }

sed 's/NODE_USER/your-user/' ../deploy/inference-node.service | sudo tee /etc/systemd/system/inference-node.service
sudo systemctl daemon-reload
sudo systemctl enable --now inference-node
journalctl -u inference-node -f
```

Check after starting: `ss -ltnp` shows the node only on the address in `listen` (127.0.0.1 or the Tailscale IP,
never `0.0.0.0` unless the node is meant to be public behind TLS), and the engine's internal port only on
127.0.0.1.

## Defaults chosen so far

- Thinking level: **`low`** by default (`defaults.reasoning_effort`).
- The **`none`** level is offered: the engine sends an empty thinking block, which works even though the model's
  chat template only knows `low`, `high` and `max`.

## Without systemd (development)

Run `inference-node serve -config FILE` from an account in the `render` and `video` groups. The tests need no GPU:
`go test ./...`.
