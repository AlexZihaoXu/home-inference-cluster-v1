# hic: a pi session on HIC's page

A package for [pi](https://pi.dev). `/remote-control [name]` shares the open session with HIC, where its owner sees it live and can reply;
`/remote-control-off` stops it. `/hic` has the rest, also taking all of HIC out of pi again. The rules, the protocol and how it looks: `docs/remote-sessions.md`.

**A connection that is open without sharing:** while one of HIC's models is chosen, pi's line below the editor shows how busy the server is. For that, pi in the terminal keeps one connection to HIC open
(`GET /v1/remote/load`, with the key that is in pi for HIC anyway), also when the session isn't shared. It only brings numbers: the power, the temperature, the slots and how many requests there are. pi sends
nothing over it, neither about the session nor about the computer. It's closed with another provider's model, when the session is shared (then the numbers come with that), and when pi ends.

The setup script (`web/server/src/connect/`) gets these files from the server as one text and puts them into `<pi's agent folder>/hic/`, adds a `hic.json` with `{"provider": "HOST", "address": "https://HOST"}` and
enters the folder in pi's `settings.json`. An update replaces the files, but not `state.json`: that's this computer's id and which sessions are shared. `test/` stays here.

| File | |
|---|---|
| `src/index.ts` | pi's events and commands |
| `src/share.ts` | one shared session: what the server says is done here |
| `src/link.ts` | the connection: comes back, keeps to the limits, never blocks |
| `src/feed.ts`, `items.ts` | what pages are told, from pi's session file and its events with one mapping |
| `src/threads.ts`, `provider.ts` | requests to HIC's models: only what's new in a conversation, packed ([the API](../../docs/api.md#10-sending-only-whats-new)) |
| `src/commands.ts` | slash commands from HIC: which there are, and what each does |
| `src/files.ts` | images and other files that come with a message from HIC: fetched, saved, and named in the message |
| `src/waiting.ts` | messages from HIC that pi can't take yet |
| `src/background.ts`, `programs.ts` | commands in the background: pi's bash with more options, `task_stop`, waking pi; and running, logging and stopping them |
| `src/monitor.ts` | monitors: the lines that pi is told of, the file with all of them, and when a message goes out |
| `src/pattern.ts` | what they look for: regular expressions with a time limit, as pi has one thread |
| `src/agent.ts`, `helpers.ts` | helpers ([docs](../../docs/subagents.md)): the tool `agent` and the session behind each; and whose turn it is, how far each is, ending one |
| `src/workflow.ts`, `sandbox.ts`, `flows.ts`, `treeview.ts` | workflows ([docs](../../docs/workflows.md)): the tool `workflow`; the script in pi's own sandbox; how far each is, with its tree; and that tree in the terminal |
| `src/agents.ts` | the kinds of helpers: three of ours, and those from files; whether a project's may be used |
| `src/search.ts` | grep, find and ls for helpers, as commands that the main session's bash runs |
| `src/todo.ts` | the model's to-do list: the tool `todo_write`, and the reminders to keep it current |
| `src/wake.ts` | who wakes pi, so that two packages don't do it at once |
| `src/tell.ts` | what the model reads about commands and helpers |
| `src/ps.ts` | `/ps` |
| `src/watch.ts` | the same for HIC's page: the list, what one writes while somebody looks, ending one |
| `src/follow.ts` | the same for helpers: the list, and the steps of one |
| `src/browse.ts` | the files of the session's folder for HIC's page: lists, texts in pieces, pictures; only to look at |
| `src/tree.ts` | the open folders of the page's tree: many at once, and only what changes is told |
| `src/find.ts`, `ignore.ts` | finding files of that folder by a part of their name; and what `.gitignore` leaves out |
| `src/artifacts.ts` | the tool for the user's artifacts in HIC (`docs/artifacts.md`): publish a file of the folder, list, get |
| `src/notify.ts` | the tools `notify` and `notification_settings` (`docs/notifications.md`) |
| `src/secrets.ts` | hides passwords and keys, also in a text that is still written |
| `src/questions.ts` | dialogs of extensions, answered in pi or in HIC |
| `src/computer.ts` | what is kept on the computer: its id, which sessions are shared, how many helpers work at once, and a switch for `threads.ts` |
| `src/footer.ts` | what is changed in pi's own lines below the editor: that the session is shared, how the server is doing, the model's name |
| `src/load.ts` | how the server is doing: over the connection of a shared session, or a stream of its own |
| `src/glide.ts` | numbers that go to their new value instead of jumping |
| `src/look.ts`, `view.ts` | every text in the terminal, and its drawing in pi's colors |
| `src/remove.ts`, `json.ts`, `remove.mjs` | taking it out, from pi and from a command line |
| `skills/hic/` | so that pi can do it when asked |
| `skills/hic-knowledge/` | all about HIC, for questions: a page for each area, and `SKILL.md`, the index made from them (`bun test/knowledge.ts`). The web chat's model looks things up in the same pages (`web/server/src/tool-docs/knowledge.ts`) |
| `skills/background-commands/`, `skills/helpers/`, `skills/artifacts/` | the guides for the model, short; tests hold their examples against the tools |

No dependencies, no build: pi loads the TypeScript, and `remove.mjs` needs Node 22.19 or newer, or Bun. Only syntax that can be stripped.

Tests: `bun test` here. `bun test/standin.ts PORT` (with `KEY`) is a small server for trying it with a real pi.
