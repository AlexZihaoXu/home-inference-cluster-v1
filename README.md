<div align="center">

<img src="web/ui/public/favicon.svg" alt="The HIC icon: an orange blob with two eyes" width="96" height="96">

# Home Inference Cluster v1

**Your own AI chat, coding companion and API, running on the graphics cards you have at home.**

[![License: MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)
![Status: Active development](https://img.shields.io/badge/status-active_development-blue)
![Web app: TypeScript and Bun](https://img.shields.io/badge/web_app-TypeScript_%2B_Bun-3178C6?logo=typescript&logoColor=white)
![Node: Go](https://img.shields.io/badge/node-Go-00ADD8?logo=go&logoColor=white)
![API: OpenAI-compatible](https://img.shields.io/badge/API-OpenAI--compatible-cc7d5e)
![Self-hosted](https://img.shields.io/badge/self--hosted-yes-555)

<img src="docs/images/chat.webp" alt="A chat about saving money each month: the answer has a slider for the yearly return, a choice of years and a chart that follows them" width="900">

</div>

HIC (Home Inference Cluster) is a small **self-hosted platform for language models**. A **node** runs the model on a machine with a graphics card. The **web app** runs on any small server: it has the chat, accounts and usage, and spreads the work over your nodes. Other programs use the same models through an OpenAI-compatible API.

## What it does

| Part | What you get |
|---|---|
| 💬&nbsp;**Chat** | Answers with charts, calculators, checklists and [maps](docs/maps.md) you can use right in the text, web search with sources, [documents](docs/web-documents.md) (PDF, Word, Excel and more), [Python in a closed box](docs/python.md), and answers [read aloud](docs/read-aloud.md) on your own server. |
| 🖥️&nbsp;**Code&nbsp;page** | Follow and steer your [pi](https://pi.dev) coding sessions from any device, [live](docs/remote-sessions.md): each step, the project's files and what pi changed, and [commands in the background](docs/background-commands.md). |
| 🌳&nbsp;**Agents** | pi hands work to [subagents](docs/subagents.md), or runs a whole [workflow](docs/workflows.md) of them. You see the tree and what each one is doing, in the terminal and in the browser. [Scheduled jobs](docs/scheduled-jobs.md) check things at set times without filling the conversation. |
| 📚&nbsp;**Artifacts** | Texts worth keeping, from any chat or pi session, with [versions and where each came from](docs/artifacts.md). |
| 🔌&nbsp;**API** | [OpenAI-compatible](docs/api.md), with personal keys. One command sets up pi or opencode. |
| 📊&nbsp;**Usage** | Tokens, speed, cache and cost by day, chat and key, for yourself and, as an admin, for everyone. |
| 🧩&nbsp;**Nodes** | Add, pause and [configure machines from the browser](docs/web-nodes.md). A watchdog stops the engine when memory runs low or it gets too hot. |
| 🔒&nbsp;**Privacy** | pi sessions with remote control are never stored. What you delete also goes [out of the backups](docs/web-backups.md). The model only looks into [your other chats](docs/chat-search.md), or learns [where you are](docs/asking.md), when you allow it. |

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="docs/images/workflow.webp" alt="A pi session beside the tree of its workflow, with what each subagent is doing"><br><sub><b>Workflows</b>: every agent of a running job, what it's doing now, and its steps, time and tokens.</sub></td>
    <td width="50%"><img src="docs/images/files.webp" alt="A pi session beside the project's file tree and an open file"><br><sub><b>Files</b>: the project of a session, with what pi changed on top.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/images/artifacts.webp" alt="The list of artifacts beside an open document"><br><sub><b>Artifacts</b>: plans, documents and scripts, and which session made them.</sub></td>
    <td width="50%"><img src="docs/images/usage.webp" alt="The usage page with totals and a bar chart of the last 30 days"><br><sub><b>Usage</b>: what was used, when, and by which key.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/images/nodes.webp" alt="Two nodes with their model, replies, speed, memory and temperature"><br><sub><b>Nodes</b>: the machines that write the replies, and how they are.</sub></td>
    <td width="50%">
      <img src="docs/images/phone-chat.webp" alt="A cooking plan with a counter and a checklist on a phone" width="48%">
      <img src="docs/images/phone-code.webp" alt="A running workflow on a phone" width="48%"><br><sub><b>On your phone</b>: everything, and it installs as an app.</sub>
    </td>
  </tr>
</table>

<sub>All people, chats and numbers in these pictures are made up.</sub>

## How it fits together

```mermaid
flowchart TB
  B["Browser or phone"] --> W
  P["pi, opencode, scripts"] -->|"API key"| W
  subgraph S["A small server"]
    W["Web app<br>chat, accounts, usage, API"]
    W --- C["Closed containers<br>documents, Python, voice"]
  end
  W -->|"private network"| N1["Node<br>engine + graphics card"]
  W -->|"private network"| N2["Node<br>engine + graphics card"]
```

| Folder | What | Made with |
|---|---|---|
| [`node/`](node) | Runs one engine on a machine with a graphics card: chat API, machine figures, settings with rollback, logs, watchdog | Go, standard library only |
| [`web/`](web) | The web app and the API for other programs | Bun, TypeScript, React, SQLite |
| [`remote/pi/`](remote/pi) | The package `hic-core` for pi (remote control) and its extras: background commands, subagents and workflows, scheduled jobs, to-do list, artifacts, notifications | TypeScript |
| [`docs/`](docs), [`spec/`](spec) | How it all works, and the node's API as OpenAPI 3.1 | |
| [`deploy/`](deploy) | systemd units for the node and the daily backup | |

## Try it without a graphics card

A pretend node answers with sample texts, so you can look around the whole web app. You need [Bun](https://bun.sh) and `openssl`.

```sh
git clone https://github.com/AlexZihaoXu/home-inference-cluster-v1.git
cd home-inference-cluster-v1
(cd web/ui && bun install --frozen-lockfile && bun run build)
(cd web/server && bun install --frozen-lockfile)

T=$(mktemp -d); mkdir "$T/data"
(umask 077; openssl rand -hex 32 > "$T/node.key")
cat > "$T/config.json" <<EOF
{
  "listen": { "host": "127.0.0.1", "port": 8490 },
  "allowed_hosts": ["127.0.0.1:8490", "localhost:8490"],
  "node": { "url": "http://127.0.0.1:8491", "key_file": "$T/node.key" },
  "data_dir": "$T/data",
  "ui_dir": "$PWD/web/ui/dist",
  "product_name": "HIC",
  "web_tools": "stub"
}
EOF

MOCK_NODE_KEY_FILE="$T/node.key" bun web/dev/mock-node.ts &
WEB_CONFIG="$T/config.json" bun web/server/src/index.ts
```

Open http://localhost:8490 within five minutes and make the first account, which is the admin. Then write `/help` in a chat: it lists the samples, such as `/chart`, `/table` or `/diagram`. Reading documents, Python and reading aloud need their containers, so they're off here.

## Run it for real

**1. The node,** on the machine with the graphics card. Today it has an adapter for one engine, Strata NemoChonk; each engine gets its own adapter. What an engine has to be able to do, such as taking turns: [what an engine needs](docs/engine-requirements.md).

```sh
cd node
go build -o inference-node ./cmd/node            # CGO_ENABLED=0 GOARCH=arm64 also works
./inference-node keygen                          # shows two keys, only once
mkdir -p ~/.config/inference-node
cp config.example.json ~/.config/inference-node/config.json
chmod 600 ~/.config/inference-node/config.json   # then edit: keys, engine binary, model path
./inference-node serve
```

To have it start with the machine, closed off and with a memory limit, run it as a service: [running the node](docs/running-the-node.md).

**2. The web app,** on a server with Docker. Copy [`config.example.json`](web/deploy/prod/config.example.json) to `web/deploy/prod/config.json` and fill it in, put the node's key into `web/secrets/prod/node.key`, then:

```sh
web/scripts/web.sh start prod
```

It listens on `127.0.0.1:8480` only, for a tunnel or a reverse proxy with HTTPS in front. People sign in [with a password or with Google](docs/web-sign-in.md).

> [!NOTE]
> The container that reads aloud is built for ARM servers so far. On another machine its Dockerfile needs the matching packages first.

**3. Your coding agent.** **Settings > API keys** in the web app has one command that sets up pi or opencode. In pi, `/remote-control` then shows the session on the Code page. HIC sees nothing of a session before you type it.

> [!IMPORTANT]
> Keep the nodes on a private network such as [Tailscale](https://tailscale.com). Only the web app should be reachable from outside, and only over HTTPS.

## Documentation

| Topic | Document |
|---|---|
| Chat | [Documents](docs/web-documents.md), [Python](docs/python.md), [Reading aloud](docs/read-aloud.md), [Searching other chats](docs/chat-search.md), [Questions and the location](docs/asking.md), [Artifacts](docs/artifacts.md) |
| Coding with pi | [Remote sessions](docs/remote-sessions.md), [Background commands](docs/background-commands.md), [Subagents](docs/subagents.md), [Workflows](docs/workflows.md), [Scheduled jobs](docs/scheduled-jobs.md) |
| For programs | [The API](docs/api.md) |
| Running it | [The node](docs/running-the-node.md), [Nodes in the web app](docs/web-nodes.md), [Signing in](docs/web-sign-in.md), [Backups](docs/web-backups.md) |
| Building on it | [The node's API](docs/node-api.md), [the same as OpenAPI](spec/node.openapi.yaml), [What an engine needs](docs/engine-requirements.md) |

## Development

```sh
(cd node && go test ./...)      # the node, with a pretend engine
web/scripts/check.sh            # the web app: types, tests and the build
(cd remote/pi && bun test)      # the package for pi
```

None of these need a graphics card.

## Licence

[MIT](LICENSE). Some parts come from others and keep their own licences: [`web/server/NOTICE`](web/server/NOTICE), [`web/ui/src/components/ai-elements/LICENSE`](web/ui/src/components/ai-elements/LICENSE) and [`web/ui/src/components/icons/LICENSE`](web/ui/src/components/icons/LICENSE).
