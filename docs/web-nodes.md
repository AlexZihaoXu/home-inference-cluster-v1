# Nodes in the web UI

An admin adds, configures, pauses and removes nodes under **Settings > Nodes**. The web server spreads the replies over them.

## The first start

- `node` and `web_proxy` in the web server's config file are read **once**: they become the first entries in the database. From
  then on the database counts, and the server says in its log that it ignores them. Removed nodes don't come back.
- `node.admin_key_file` (optional) is the node's admin key. Without it the node can be used, but not configured from the web
  UI; the key can also be entered there later.
- A server without any node starts too, and says so on its page.

## The nodes' keys

- They are encrypted in the database (AES-256-GCM) with a key of the web server's own, in the file `server_key_file` (default:
  `server.key` in the data folder; prod has a folder of its own for it; mode 600). It is made on the first start.
- **Back that file up, but not next to the database** ([web-backups.md](web-backups.md)). Together they give the nodes' keys away; the database alone doesn't.
- Without the file the server makes a new one and starts, but the stored keys can't be read: enter them again on each node's
  page. A file that is there but damaged stops the server instead, so that nothing is lost by accident.
- Keys never leave the server. The web UI only learns whether each one is set. They are only sent to the address they were
  entered for: a new address needs them again.

| Key | Needed for |
|---|---|
| inference | writing replies |
| admin | starting, stopping and configuring the engine, its log |
| web (a key with the `web` permission) | web searches and pages through the node ([node-api.md, section 12](node-api.md#12-web-proxy)) |

A node with only a web key gets no replies.

## Which node writes a reply

1. Only nodes that are ready, not paused, and have the model.
2. The node that wrote in the chat last, because it still knows the conversation. Exception: waiting there would take longer
   than reading the conversation anew on another one (plus 5 seconds).
3. Else the node where it's soonest its turn; among equals the one with the most free slots.

The reply stays there, with all its slices and tool calls. If the node fails before anything was written, the next one gets it,
each once. After that, what was written stays and the reply ends with a note.

While more replies take turns than a node has slots, the server tells each page how long a round is and which part of it is its own. The
page then shows the text at the average over one round, about half a round behind, instead of in bursts (`web/shared/pace.ts`; Settings,
General, "Even pace", saved in the browser). What is saved isn't held back. Programs get the same unless the owner of the key turns it off
("Even pace for API keys", saved in the account; `web/server/src/outside/even.ts`).

**Slots of different sizes** ([node-api.md](node-api.md#slots-of-different-sizes)): which slot a conversation gets is the
node's matter. A reply that has to wait there for one of the large slots gives its turn to someone who fits in a small one. Those who
share a large slot take turns in it, each for twice as many tokens as usual, because putting a long conversation away and
fetching it again takes up to a second; their pages show an even pace over that round, the others' don't notice.

**Slots that share their room:** a node may take a conversation of any length in every slot, but not four very long ones at once.
It says how much they can have together (`context_room`), and the server counts: what the node said of a prompt, or an estimate
before that, with what was written and two slices more. When the next one doesn't fit beside those that write, it's first in line.
The others give their turn at the end of their slice, until there is room for it. Smaller ones may begin meanwhile if it doesn't
have to wait longer for that. So two chats of 400,000 tokens are written in turns, while short ones go on beside them.

**Only what's new goes there.** Nodes remember conversations for about 10 minutes ([node-api.md](node-api.md#sending-only-whats-new)),
so the server sends each one only the messages it doesn't have, for the chats and for every program with an API key. It keeps the
names of conversations (hashes) for that, never their content; pictures of a chat are only read from the disk when a node
needs them. A node that has forgotten one, or that never had it, gets everything once. Older nodes always do.

**Which model:** the one an admin chose under Settings > Models. Without a choice: the first known one that can be used now. A
model on several nodes is one model; effort levels, pictures, tools and context are what all of its nodes can do.

**Health:** every node is asked every 12 s, sooner while its engine starts or stops, less often (up to 30 s) while it can't be
reached. A reply asks its node again right before it's sent.

## Pausing, stopping, removing

All of them let running replies finish first, over all their slices, and give the node nothing new meanwhile. "Now" cuts them
off. A pause outlives a restart of the web server; a stop or restart that still waits doesn't.

What admins do to nodes is kept in a list (who, when, what), the last 1,000 entries.

## Trying it without a GPU

Several mock nodes make a small platform; see the head of `web/dev/mock-node.ts`.
