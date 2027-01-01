# What only admins can do
Admin settings: people, invites, passwords, requests, model, prices, nodes, node offline, log, public links.

These pages are in Settings, under "Admin".

## Usage of everyone, Requests

- **Usage** (its page is called "Usage of everyone"): totals, electricity with idle and cost, and a table of people.
- **Requests:** each request to a model with person, chat or key, tokens, cache, waiting, first token, total time and result. Filters: Person, Through, Cache, Outcome, and Node if there are several.
- Both have numbers only, never what was written.

## People

| Server with passwords | Server with Google |
|---|---|
| "Add person" with name and email. A temporary password is shown once: pass it on | "Add people", one address on each line, also as `address \| name`. HIC sends no mail: pass on the link |
| "New temporary password" for someone who forgot theirs. It signs out all their devices, and their API keys stop until they have chosen their own | They sign in with Google. There is no password here |
| "Disable" and "Enable": chats are kept | "Remove from the list" and "Put back on the list": chats are kept |
| "Remove" deletes the account with all chats, for good | "Delete account", for people who aren't on the list any more |

- Both: "Make admin", "Not an admin any more", and "API keys" to switch off or on somebody's key.
- Disabled, or off the list: sessions, keys and links stop at once.
- An admin can't disable or remove themselves: another admin has to. One admin always stays. With Google, the first admin is set on the server and can't be changed here.

## Models

- **Name:** shown to everyone, and makes the id for programs. The old id goes on working until another model gets that name.
- **Prices:** US dollars per million tokens (Input, Cached input, Output). None at first. Only for the estimate "Would have cost" in Usage.
- **Model for replies:** which model writes in the web chat, for everyone, and which one `default` is for pi and programs. Only there with several models. At first it's automatic.

## Nodes

- **Add node:** its address and its inference key. With an admin key the engine can also be managed from here. "Check" tries it first.
- **Pause:** no new answers go there. "Resume" ends that. **Remove** takes the node out.
- **Engine:** Start, Stop, Restart. Running answers are finished first, unless the admin chooses not to wait. Loading takes a minute or two.
- **Web access:** lets the chat's web search and pages go through this node. It needs the node's web key.

Engine settings count from the next start of the engine ("Save and restart"). If it doesn't start with them, the node goes back to the last ones that worked. The most important:

| Setting | Effect |
|---|---|
| Context length | how much of a conversation the model sees. Longer needs more memory |
| Replies at the same time | the number of slots. More slots, less waiting, more memory |
| Sizes of the slots | slots of different sizes, for example some small and one large. Used instead of the two settings above |
| Keep conversations on disk | long conversations go on quickly. On at first |
| Disk space for conversations | 64 GB at first. When it's full, the oldest go |

### When a node is offline or has trouble

Its page in Settings > Nodes shows the state and the reason, temperature, memory, slots and, with the admin key, the engine's log.

| State | What to do |
|---|---|
| Can't be reached | the machine, its node program or the network between is down: look there |
| No access | the node refused, often because of a wrong key: enter it again under "Connection" |
| Stopped by the watchdog | memory ran low, it got too hot or the disk is full. After low memory a newer node starts its engine again by itself when enough is free, at most 3 times an hour and 6 in 6 hours; "Stop" ends that. Else remove the cause, then "Start" |
| Stopped by an error | read the log, undo the last change of the settings, then "Start" |
| Stopped, Paused | "Start" or "Resume" |

Admins get a notification when a node is offline for a minute without an admin having paused or stopped it, and when it's back. A model that is loading has 5 minutes. Settings > Notifications > "Node offline" turns it off; "This device" has to be on.

## Server

| Setting | At first | Effect |
|---|---|---|
| App name | HIC | what the app is called when it's installed, and on the sign-in page. Installed already: remove it and add it again. On an iPhone, notifications are then turned on again too. Empty the field for the first name |
| Slice length | 2,048 tokens | how much an answer writes before the next has its turn. 64 to 65,536. Shorter: others wait less, but long answers stand still more often |
| People at the same time | 4 for each node | the next ones wait in line. 1 to 100 |
| Public links | on | "anyone with the link" for artifacts and files. Off stops such links at once; on again, they work again |
| Places | one, "Home" | locations of nodes, each with its own electricity prices. All in one currency |
| Price of a kWh | none | for each place, needed for the cost of electricity. By time of day, weekends, holidays, with losses, tax and rebate |

## Only on the server itself

Not in Settings: installing HIC, passwords or Google, the first admin, a lost password of the only admin, making and restoring backups, how long incognito chats stay, the longest answer. The README and `docs/` in HIC's repository say how.
