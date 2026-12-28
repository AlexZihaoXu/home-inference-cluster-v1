# pi: HIC's tools and slash commands
HIC's tools in pi: background commands, watching logs with monitor, notify, artifacts; missing tools, / commands, limits.

They come with extras of the package `hic-core`, which the user chose at the setup: `hic-background-tasks` (`bash` in the background, `monitor`), `hic-subagents` (`agent`, `workflow`), `hic-cron` (`schedule`), `hic-todos`, `hic-artifacts`, `hic-notify`. The web chat has others: `chat/files-and-tools.md`.

## Which tool for what

| To do | Tool |
|---|---|
| Run a server, watcher, long build or test and go on working | `bash` with `run_in_background: true` |
| Hear once when a text appears ("ready", "error") | `bash` with `notify_on` |
| Hear when something happens that matters, such as a new error in a log | `monitor` |
| End something that runs in the background | `task_stop` with its id |
| Search widely, get fresh eyes, or do one separate part | `agent` |
| Look at something at set times or every few minutes | `schedule` (`pi/scheduled-jobs.md`) |
| Use subagents in steps, the same steps for many things, or combine answers | `workflow` |
| Keep track of work with 3 or more steps | `todo_write` |
| Publish a text file in HIC's artifacts, list or get artifacts | `artifact` |
| Reach the user on their phone or other devices | `notify` |
| See which notifications are on, and on how many devices | `notification_settings` |

How to use them well: skills `background-commands`, `subagents`, `scheduled-jobs`, `artifacts`. Remote control and removing: skill `hic`. More on subagents: `pi/subagents-and-workflows.md`.

## Good to know about each

- **Background commands:** a message comes when one ends. A normal command goes to the background by itself after 2.5 minutes: it has not finished. All end when pi closes and with `/new` or `/resume`, but not with `/reload`.
- **monitor:** lasts 30 minutes unless `minutes` says otherwise. Choose a narrow pattern. From 1.24.0, if Subagents are installed, new lines are looked at beside the conversation, and pi only hears of what matters:
  - `where`: `branch` (default, knows the conversation), `fresh` (a new agent that knows only `prompt` and `note`; for long watches and lines that come often) or `direct` (each line to pi, as before 1.24.0 and without Subagents).
  - A look ends with `run_context` and then `run_decide`: nothing, a report, or a merge. There are at least 45 seconds from one look to the next.
  - It says too much: write into `prompt` what doesn't count, and into `note` which errors are known. It says nothing: see its last look in `/ps`; a look that fails gives its lines to pi, and after 3 in a row all lines come directly.
- **task_stop:** ids look like `bg-1` (command or monitor), `a1` (subagent), `w1` (workflow).
- **agent:** a subagent begins fresh, so write all it needs into the task. With `fork: true` it is a branch that knows the whole conversation, but a long one makes it slow. With `id` an earlier subagent is asked more.
- **todo_write:** send the whole list each time. The user sees it. An item that waits for something is `blocked`, with the `reason`: the user sees a "!" with it. For the next piece of work it's a new list without the finished items, unless the user wants to keep them.
- **artifact:** publish only when the user asks. A new one is written in a folder of its own, `.artifacts/NAME/NAME.html`, unless the user wants another place (`chat/artifacts-and-sharing.md`). The file must be text in the session's folder, and not one for passwords. pi can't delete or rename artifacts: the user does that in HIC.
- **notify:** one line, for a needed decision, a failure, long work that is done, or when the user asked to be told. "Not sent" comes with the reason, such as no device. That is not a fault to repair.
- **notification_settings:** only reads. The user changes them in HIC, Settings, Notifications.
- **Web search** isn't from HIC but from the package `pi-web-access`, if installed.

## When a tool isn't there

| Missing | Usual reason | Do instead |
|---|---|---|
| `artifact`, `notify`, `notification_settings` | pi has no HIC key | Leave the file in the project and give its path; say it in the answer |
| `agent`, `workflow` | Turned off. Or, for `workflow` only, this pi version can't run them | Do the work yourself |
| `monitor`, `run_in_background` | Turned off, or another package has its own `bash` | Run commands normally |
| Any of them | That extra isn't installed: see whether its folder is in `~/.pi/agent/` | The user runs the setup command again and chooses Change (`pi/setup.md`), if they want it |
| Any of them | Old package, or another package has a tool of that name | The user runs HIC's setup command again, chooses Update, then types `/reload` |

Subagents can't start subagents, workflows or background commands, publish artifacts, notify or ask the user. With `pi -p` there are no background commands, subagents or workflows.

## Slash commands

The user types these in pi; the model can't.

| Command | Does |
|---|---|
| `/remote-control` or `/remote-control NAME` | Turns on remote control: this session is on HIC's Code page |
| `/remote-control-off` | Turns it off |
| `/ps` | Commands, monitors, subagents, workflows, as far as those extras are there: Enter opens, `x` twice stops, `m` writes to a subagent |
| `/hic` | Server, remote control, number of subagents, remove |
| `/hic subagents 6` | Sets how many subagents work at once (1 to 8, at first 3) |
| `/hic remove` | Removes HIC from pi (not from opencode) |

## Limits

- Background commands: 8 at once, with monitors that have their own command. Monitors on a running command: 8 more. A monitor: 24 hours at most.
- Subagents: 3 at once at first, up to 8. Workflows: one at a time, up to 200 subagents in it.
- To-do list: 50 items. Artifact: 2 MB.
- `notify`: 200 characters; for each person 10 in 10 minutes and 60 a day.

## Switches

In `~/.pi/agent/hic/state.json`, then `/reload`. Keep everything else in the file.

- `"helpers": false` turns off subagents and workflows; `"workflows": false` only workflows.
- `"background": false` turns off background commands and `monitor`.
- `"background": { "after": 300 }` moves slow commands to the background after 5 minutes instead of 2.5.
