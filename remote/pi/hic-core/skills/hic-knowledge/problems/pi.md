# Problems with pi and opencode
Setup script, 401, missing tools or models, RC OFFLINE, remote control, subagents, long conversations, opencode.

The setup command is in HIC under Settings, API keys, "Set up a coding agent". To repair or update, run it again, choose "Update", then type `/reload` in pi. Nothing updates itself.

- macOS, Linux: `curl -fsSL https://YOUR-SERVER/connect.sh | bash`
- Windows PowerShell: `irm https://YOUR-SERVER/connect.ps1 | iex`

## Setup script

- "This asks a few questions, so it needs a terminal": the user has to run it in a terminal. pi can't.
- "That isn't a whole key", "That isn't a key from here": copy the key again. It begins with `sk-inf-`.
- "has comments or isn't plain JSON, so it was left as it is": add by hand what the script shows.

## 401 and the API key

- "This API key isn't valid. It may have been deleted.": make a new key in Settings, API keys, then run "Update", which asks for it.
- "This API key was switched off by an admin", "The account this API key belongs to is disabled": ask the admin.
- "has to sign in and choose a new password first": do that in the browser.
- Use another key although the old one works: `pi/setup.md` has the command.

## Models

- A model is missing: run "Update", `/reload`, then choose it with `/model`.
- An older session can't restore its model and goes on with another: it was renamed or taken away. Choose one with `/model`.
- "model offline" or "model starting" in pi's status line: wait, or ask the admin.

## Tools are missing

`agent`, `workflow`, `monitor`, `artifact` or `notify` isn't there:

1. That extra isn't installed. Each has a folder in `~/.pi/agent/`: `hic-subagents` (`agent`, `workflow`), `hic-background-tasks` (`monitor`), `hic-cron` (`schedule`), `hic-artifacts`, `hic-notify`, `hic-todos`. If the user wants it: run the setup command again, choose "Change", switch it on, then `/reload`.
2. The HIC package is missing or old: run "Update", choose Yes if it asks "Follow pi from HIC?", then `/reload`.
3. It was turned off in `~/.pi/agent/hic/state.json`: `"helpers": false`, `"workflows": false` or `"background": false`. Workflows need subagents. Take it out, then `/reload`.
4. "Subagents of HIC are off", "Workflows of HIC are off", "Commands in the background are off": another package has a tool of the same name. To use HIC's, remove that package.
5. "Workflows are off: they don't work with this version of pi": `agent` still works. Try a newer pi.
6. Only `artifact` and `notify` are missing: pi has no valid setup for HIC. Run "Update".
7. `pi -p` and JSON mode have no subagents, workflows or background commands.

Web search comes from another package, which the setup script offers.

## Remote control and RC OFFLINE

- `RC OFFLINE`: no connection to HIC for 30 seconds. pi goes on working and keeps trying.
- The session isn't on the Code page: type `/remote-control`. It's never on by itself, except after `/new` in a session that has it. The browser must use the account of the API key in pi.
- "Remote control is on for too many sessions already": 10 at most. Type `/remote-control-off` in one, then `/remote-control` here.
- "Another pi has this session open, with remote control": use that one, or type `/remote-control` here to take it over.
- "This package is too old for HIC", "HIC doesn't take this API key any more": run "Update", then `/reload`.
- No notification: turn on Settings, Notifications, "This device" on each device, and `/remote-control` for the session. None comes while the user is at it on a screen (mouse, key or touch in the last 2 minutes) unless they ask pi for one, or for work under a minute, also if it failed.

## "HIC is restarting, waiting…", "HIC can't be reached, waiting…" or "The model is offline, waiting…"

- HIC is being updated, there's no way to it, or the model isn't running. pi waits and goes on by itself, with its subagents and workflows, however long it takes (from 1.29.0). Leave pi open: closing it or `/reload` ends subagents and workflows. Afterwards the line says "HIC was back after 14 s". Nothing to do; Esc or Stop ends the wait.
- It takes long: check the internet connection, or ask the admin. If it was more than 10 minutes, a notification says that pi goes on (with `hic-notify`).
- "… for 10 minutes, so pi stopped waiting": only with `pi -p`. With 1.28.0 also otherwise, and it didn't wait for an offline model: run "Update", then `/reload`.
- "Connection lost while this was written": the step that was being written didn't run. pi asks for it again by itself.
- An older package shows a red error such as "terminated" and gives up after three tries: run "Update", then `/reload`.

## Long conversations

pi summarizes a long conversation to make room. That can take a minute or more, and messages wait meanwhile. `/compact` starts it early.

- "the prompt is longer than the model's context window", or "exceeds the context window", in red: HIC's limit was lowered after pi was set up, and pi summarized too late. Send `/compact`, then go on. From 1.29.3 pi asks HIC for the limit while it works: run "Update", then `/reload`.
- "To download or play files from here, update HIC on …" on the Code page: the package is older than 1.30.0. Run "Update", then `/reload`.

## Subagents, workflows, commands

- "Waits for its turn": 3 subagents work at once, unless that was changed: `/hic subagents 6` (1 to 8). With more, each is slower.
- 429, too many requests: at most 10 at once with one key, and 20 over all keys of a person. Use fewer subagents or sessions.
- A subagent hangs: in `/ps`, choose it and press `x` twice to stop it, or `m` to write to it.
- Closing pi, `/new` and `/resume` end subagents, workflows and background commands. `/reload` stops only subagents and workflows, and pi can let single subagents go on after it.
- A command goes to the background after 2.5 minutes (`/ps` shows it).

## opencode

- Choose the model with `/models`. Key or models wrong: run "Update".
- HIC's remote control, subagents, artifact tool and notifications are only for pi.

## Still wrong

Tell the admin the message and time, never the API key.
