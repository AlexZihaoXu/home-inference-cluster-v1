# hic-core: a pi session on HIC's page

A package for [pi](https://pi.dev). `/remote-control [name]` turns on remote control for the open session: it's on HIC then, where its owner sees it live and can reply;
`/remote-control-off` turns it off. `/hic` has the rest, also taking all of HIC out of pi again. The rules, the protocol and how it looks: `docs/remote-sessions.md`.

**A connection that is open without remote control:** while one of HIC's models is chosen, pi's line below the editor shows how busy the server is. For that, pi in the terminal keeps one connection to HIC open
(`GET /v1/remote/load`, with the key that is in pi for HIC anyway), also without remote control. It only brings numbers: the power, the temperature, the slots and how many requests there are. pi sends
nothing over it, neither about the session nor about the computer. It's closed with another provider's model, with remote control (then the numbers come with that), and when pi ends.

The setup script (`web/server/src/connect/`) gets these files from the server as one text and puts them into `<pi's agent folder>/hic-core/`, adds a `hic.json` with `{"provider": "HOST", "address": "https://HOST"}` and
enters the folder in pi's `settings.json`. What the package keeps is not there but in `<pi's agent folder>/hic/state.json`: this computer's id and which sessions have remote control. `test/` stays here.

| File | |
|---|---|
| `src/index.ts` | pi's events and commands |
| `src/share.ts` | one session with remote control, `shared` in the code: what the server says is done here |
| `src/link.ts` | the connection: comes back, keeps to the limits, never blocks |
| `src/feed.ts`, `items.ts` | what pages are told, from pi's session file and its events with one mapping |
| `src/models.ts` | HIC's models in pi: new ones, names, context, thinking and prices, kept up to date in `models.json` and in the model in use |
| `src/threads.ts`, `provider.ts` | requests to HIC's models: only what's new in a conversation, packed ([the API](../../docs/api.md#10-sending-only-whats-new)) |
| `src/outage.ts` | HIC restarts or can't be reached: all requests wait together and go on ([docs](../../../docs/remote-sessions.md#when-hic-is-away)) |
| `src/commands.ts` | slash commands from HIC: which there are, and what each does |
| `src/files.ts` | images and other files that come with a message from HIC: fetched, saved, and named in the message |
| `src/waiting.ts` | messages from HIC that pi can't take yet |
| `src/hub.ts` | how the packages find each other, and what they know of each other (below) |
| `src/runs.ts`, `ps.ts` | what runs beside the conversation, of all packages: the number in the status line, the tool `task_stop`, what HIC's page asks for; and `/ps` |
| `src/mailbox.ts`, `wake.ts` | news of commands and subagents as one message that wakes pi; and who wakes it, so that two packages don't do it at once |
| `src/merge.ts` | the steps of a branch that become part of the conversation: where they stand, whether they fit, and what a summary makes of them |
| `src/tell.ts`, `programs.ts`, `ask.ts` | what several packages need: words for the model, output as people read it, a request to HIC with the key |
| `src/browse.ts` | the files of the session's folder for HIC's page: lists, texts in pieces, pictures; only to look at |
| `src/tree.ts` | the open folders of the page's tree: many at once, and only what changes is told |
| `src/find.ts`, `ignore.ts` | finding files of that folder by a part of their name; and what `.gitignore` leaves out |
| `src/secrets.ts` | hides passwords and keys, also in a text that is still written |
| `src/questions.ts` | dialogs of extensions, answered in pi or in HIC |
| `src/computer.ts` | what is kept on the computer: its id, which sessions have remote control, how many subagents work at once, and a switch for `threads.ts` |
| `src/footer.ts` | what is changed in pi's own lines below the editor: that remote control is on, how the server is doing, the model's name |
| `src/load.ts` | how the server is doing: over the connection of a session with remote control, or a stream of its own |
| `src/glide.ts` | numbers that go to their new value instead of jumping |
| `src/look.ts`, `view.ts` | every text in the terminal but those of one part, and its drawing in pi's colors |
| `src/remove.ts`, `json.ts`, `remove.mjs` | taking it out, from pi and from a command line |
| `skills/hic/` | so that pi can do it when asked |
| `skills/hic-knowledge/` | all about HIC, for questions: a page for each area, and `SKILL.md`, the index made from them (`bun test/knowledge.ts`). The web chat's model looks things up in the same pages (`web/server/src/tool-docs/knowledge.ts`) |

## The other packages

Each is a folder beside this one, has the same version, and brings one thing. Without this package they do nothing but say so in one line; this one works without any of them.

| Package | File | |
|---|---|---|
| `hic-background-tasks` | `background.ts`, `programs.ts` | commands in the background: pi's bash with more options; and running, logging and stopping them |
| | `monitor.ts`, `pattern.ts` | monitors: the lines that pi is told of, the file with all of them, when a message goes out; and what they look for: regular expressions with a time limit, as pi has one thread |
| | `looks.ts` | who looks at a monitor's lines before pi does: when a look begins, and what comes of it |
| | `watch.ts` | the same for HIC's page: the list, what one writes while somebody looks, ending one |
| `hic-subagents` | `agent.ts`, `helpers.ts` | subagents ([docs](../../../docs/subagents.md)): the tool `agent` and the session behind each; and whose turn it is, how far each is, ending one |
| | `message.ts`, `from.ts` | the tool `message`: the main agent and the subagents write to each other, with questions, replies, reminders, limits, and who waits for whom; and the line at the top of a message that says who wrote it |
| | `agents.ts`, `search.ts` | the kinds of subagents, three of ours and those from files; and grep, find and ls for them, as commands that the main session's bash runs |
| | `workflow.ts`, `sandbox.ts`, `flows.ts`, `treeview.ts` | workflows ([docs](../../../docs/workflows.md)): the tool `workflow`; the script in pi's own sandbox; how far each is, with its tree; and that tree in the terminal |
| | `beside.ts` | runs beside the conversation, for scheduled jobs and monitors: one at a time, the tools `run_context` and `run_decide`, and the rule between them |
| | `follow.ts` | the same for HIC's page: the list, and the steps of one |
| `hic-cron` | `cron.ts`, `jobs.ts`, `times.ts` | scheduled jobs ([docs](../../../docs/scheduled-jobs.md)): the tool `schedule`, and a run from its script to what comes of it; the list and the clock; and when a job is due. The runs are subagents (`beside.ts` there), so it needs `hic-subagents` too |
| `hic-todos` | `todo.ts` | the model's to-do list: the tool `todo_write`, the list above the input, and the reminders to keep it current |
| `hic-artifacts` | `artifacts.ts` | the tool for the user's artifacts in HIC (`docs/artifacts.md`): publish a file of the folder, list, get |
| `hic-notify` | `notify.ts` | the tools `notify` and `notification_settings` (`docs/notifications.md`) |

In each, `index.ts` is what pi loads: it's the same but for the name, and loads the rest only if that works. `part.ts` is the package as this one sees it, `look.ts` its texts in the terminal and `tell.ts` those for the model.
`skills/` has the guides for the model, short; tests hold their examples against the tools.

pi loads every package with its own copy of all modules, also of the files here that the others import (`../../hic-core/src/...`). So nothing is shared by variables of a module: `hub.ts` hands over objects on `pi.events`,
in whatever order the packages are loaded. All that pi says goes to this package first, which calls the others in one order. `test/hub.test.ts` has them in every order, alone, without this one and in different versions,
and holds the tools of all together against `test/tools.json`: a tool that is changed on purpose is changed there too.

No dependencies, no build: pi loads the TypeScript, and `remove.mjs` needs Node 22.19 or newer, or Bun. Only syntax that can be stripped.

Tests: `bun test` in the folder above. `bun test/standin.ts PORT` (with `KEY`) is a small server for trying it with a real pi.
