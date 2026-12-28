# Running the node

The node is meant to run as a **systemd service** (the chosen way). The unit is
[`deploy/inference-node.service`](../deploy/inference-node.service). The optional web proxy adds a second service,
the fetcher ([Web proxy](#web-proxy)).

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

### One machine's own settings

Put them in `/etc/systemd/system/inference-node.service.d/local.conf`, so the unit itself stays the same everywhere:

```ini
[Service]
# Nothing it needs lives in a home folder (engine, libraries and models are under /opt/strata).
ProtectHome=yes
# It may talk to itself and the web server, nothing else; that also keeps the engine offline.
IPAddressDeny=any
IPAddressAllow=localhost 100.x.y.z 100.a.b.c
# After a reboot the Tailscale address can appear late; the node can't listen on it before that.
ExecStartPre=/bin/sh -c 'for i in $(seq 60); do ip -o addr show | grep -qF " 100.x.y.z/" && exit 0; sleep 2; done; exit 1'
TimeoutStartSec=150
```

Here `100.x.y.z` is the node's own address and `100.a.b.c` the web server's.

### Pyroclast instead of strata

Everything of the other engine lies beside what is there, so that the way back stays open: another config, one drop-in.
Both configs need a node that knows `other_ckpt_dir`; an older one refuses to start with it, so keep the untouched config
with the old program.

1. Write a second config from [`config.pyroclast.example.json`](../node/config.pyroclast.example.json): the same keys and
   addresses, a `state_dir` of its own, a `ckpt_dir` of its own, and strata's folder as `other_ckpt_dir`. If `ckpt_dir`
   was `auto`, that is `auto` here. In the old config, add the new engine's folder as `other_ckpt_dir`, for the way back.
2. Install the drop-in [`deploy/inference-node-pyroclast.conf`](../deploy/inference-node-pyroclast.conf). It adds what the
   engine needs and takes nothing from the sandbox.
3. Stop the node, put the new config in the old one's place (keep that one), start the node.

Keep the three `MALLOC_…` lines in `env`. Without them the engine's heap holds on to memory it no longer uses: after some
30 pictures that was about 0.6 GB more, and requests with many pictures made it worse. The speed is the same. The engine also
keeps the last 32 pictures ready, up to 0.5 GB: leave that much, and about 0.7 GB for moments with many pictures, free above
`min_ram_gib`.

**Emptying can't be undone.** The first start with the new engine removes all conversations that strata saved. No chat is
lost, but the first request in each reads its whole text again. The same happens on the way back: put the old config
in its place, remove the drop-in, `daemon-reload`, restart. Without `other_ckpt_dir`, or if the log says that not all could
be removed, conversations that people delete later stay in the other engine's folder.

### Second watchdog

The node's own watchdog stops the engine on low memory, heat or a full disk. `inference-node-guard` is a second one
outside the node, with the same limits: it still works when the node hangs, and it also reacts to a GPU reset in the
kernel log. It starts with the node. When it stops the node, the node stays off until someone starts it, also after low RAM.

When the node's own watchdog stopped the engine for low RAM, the node [starts it again by itself](node-api.md#after-low-ram) as soon as
there is enough. That only works while the node runs, so give this second one a lower limit for RAM (`--min-ram-gib`) than
`watchdog.min_ram_gib` in the node's config: then the node is the first to act.

```sh
sudo install -D -m 0755 deploy/inference-node-guard.py /usr/local/lib/inference-node/guard.py
sudo install -m 0644 deploy/inference-node-guard.service /etc/systemd/system/   # --gpu: the GPU's PCI address
sudo systemctl daemon-reload
sudo systemctl enable inference-node-guard
```

### Check

After starting, `ss -ltnp` shows the node only on the address in `listen` (127.0.0.1 or the Tailscale IP,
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

## Web proxy

Optional, off by default: the node can make the web UI's search and page requests from its own internet
connection (API: [node-api.md section 12](node-api.md#12-web-proxy)). Two services work together:

- **The node** (`inference-node serve`) checks the key (it needs the `web` permission), the request and the URL,
  limits and logs, and forwards to the fetcher. Its own unit keeps no internet access, and neither does the engine.
- **The fetcher** (`inference-node webfetch`), a separate service: it makes the request. It listens on
  127.0.0.2:8095 only and checks every address it connects to (public addresses only, DNS rebinding and redirects
  included). Its unit, [`deploy/inference-node-webfetch.service`](../deploy/inference-node-webfetch.service), is a
  strict sandbox and a second layer: a throwaway user (`DynamicUser=`), no GPU or devices, no writable files, no home,
  256 MiB, a system call filter, and a firewall (`IPAddressDeny=`) that drops private, CGNAT/Tailscale, link-local,
  loopback and other special ranges, IPv4 and IPv6. `IPAddressAllow=` wins over the denies and punches two exact
  holes: 127.0.0.2 (its listener; the node connects from there too, so 127.0.0.1, where the engine listens, stays
  closed) and 127.0.0.53 (systemd-resolved's DNS stub; change it if `/etc/resolv.conf` names another local
  resolver).

The node and the fetcher share a secret: a file the node reads directly, and systemd hands the fetcher a copy
(`LoadCredential=`). It stops other local programs from using the fetcher. (The engine runs as the node's user and
could read the file too; the fetcher's own rules still apply to anything that uses it.)

### Node and fetcher on a GPU node

```sh
# the secret, and the fetcher config (no keys in it)
sudo install -m 0600 -o NODE_USER /dev/null /etc/inference-node/webfetch.secret      # empty, mode 600 first
head -c 32 /dev/urandom | base64 | tr -d '=+/\n' | sudo tee /etc/inference-node/webfetch.secret >/dev/null
sudo install -m 0600 node/webfetch.example.json /etc/inference-node/webfetch.json   # "secret_file": "webfetch.secret"

sudo install -m 0644 deploy/inference-node-webfetch.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now inference-node-webfetch
```

In the node config, turn it on and give a key the `web` permission (existing keys don't get it):

```json
"web": { "enabled": true, "fetcher_url": "http://127.0.0.2:8095",
         "fetcher_secret_file": "/etc/inference-node/webfetch.secret", "max_concurrent": 4, "timeout_s": 30 },
"keys": [ ..., { "name": "webui-web", "role": "inference", "sha256": "…", "permissions": ["web"] } ]
```

`inference-node keygen -role web` makes such a key (prints it once, and the entry). Restart the node. Check:
`ss -ltnp` shows the fetcher only on 127.0.0.2:8095; `GET /v1/node/info` shows `capabilities.web_fetch: true`
and `GET /v1/node/stats` shows `web.fetcher: "up"`. If the node unit uses `IPAddressAllow=`, it must allow
127.0.0.2 (`localhost` covers it).

`webfetch.json` fields: `listen` (loopback only, default `127.0.0.2:8095`), `secret_file` (relative to the config
file), `post_allow` (exact URLs that may receive a POST; default: the MCP endpoints of Parallel, Keenable and Exa,
which the web UI searches with), `max_body_mib` (4), `timeout_s` (30), `max_concurrent` (8), `log.level`.

### Proxy-only node (no GPU, no engine)

The same two services, with a node config that has no engine and no models:

```json
{
  "node": { "name": "proxy-1" },
  "listen": { "address": "100.x.y.z", "port": 8090 },
  "allowed_sources": ["<web server's Tailscale address>"],
  "keys": [ { "name": "webui-web", "role": "inference", "sha256": "…", "permissions": ["web"] } ],
  "engine": { "adapter": "none" },
  "models": [],
  "web": { "enabled": true, "fetcher_secret_file": "/etc/inference-node/webfetch.secret" },
  "state_dir": "/var/lib/inference-node"
}
```

On such a node the unit needs no GPU groups, locked memory or big memory cap: drop `SupplementaryGroups=`,
`LimitMEMLOCK=` and set `MemoryMax=256M`. Chat answers `404 no_engine`, `/v1/models` is empty, and the watchdog
doesn't run (there is no engine to stop); stats still work.

## Defaults chosen so far

- Thinking level: `defaults.reasoning_effort` is where new chats in the web app begin, and what a request without a level
  gets. The example has **`low`**; **`minimal`** is quicker on hard questions and gets a few more of them wrong.
- Sampling for NemoChonk: **temperature 1.0, top_p 1.0, min_p 0.005**, no top_k, as its makers recommend for every thinking
  level (the model card). Set all of them in `defaults`: what is left out is filled in by the engine, which uses top_p 0.95,
  and their repository says that this makes endless answers more likely. A request's own values win.
- The **`none`** level is offered: the engine sends an empty thinking block, which works even though the model's
  chat template only knows `low`, `high` and `max`.
- The **`minimal`** level is offered with Pyroclast: `low`, but with at most 1,024 tokens of thinking, and notes that tell the
  model how much is used. Number and texts are in the config (`thinking_budgets`,
  [node-api.md](node-api.md#levels-with-a-budget)); a change needs a restart of the node. To leave it out, remove `minimal` there
  and in `thinking_levels`. Strata can't do it.

## Without systemd (development)

Run `inference-node serve -config FILE` from an account in the `render` and `video` groups. The tests need no GPU:
`go test ./...`.
