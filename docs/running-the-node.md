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

## Images (vision projector)

A model takes images only when the engine runs with its vision projector, a separate GGUF file (for NemoChonk the
Pixtral projector). Set its absolute path in the model entry, next to `weights` (the file name below is only an
example):

```json
"models": [{
  "id": "nemochonk-nano-95b-a7b_mxfp4",
  "weights": "/models/NemoChonk-Nano-95B-A7B-MXFP4_MOE/Nano-95B-A7B-DERISKED-MXFP4_MOE-00001-of-00002.gguf",
  "mmproj": "/models/NemoChonk-Nano-95B-A7B-MXFP4_MOE/mmproj.gguf",
  ...
}]
```

The node then starts the engine with `--mmproj PATH` and reports `capabilities.images: true`; leave it empty (or
out) for a text-only model. The file must exist when the node starts (it counts in the model fingerprint), and the
service must be able to read it. Changing it needs a node restart.

## Defaults chosen so far

- Thinking level: **`low`** by default (`defaults.reasoning_effort`).
- The **`none`** level is offered: the engine sends an empty thinking block, which works even though the model's
  chat template only knows `low`, `high` and `max`.

## Without systemd (development)

Run `inference-node serve -config FILE` from an account in the `render` and `video` groups. The tests need no GPU:
`go test ./...`.
