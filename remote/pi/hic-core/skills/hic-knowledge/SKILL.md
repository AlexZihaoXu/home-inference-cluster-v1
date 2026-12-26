---
name: hic-knowledge
description: Everything about HIC, the user's own AI server - its models, speed and limits, web chat, Code page, tools in pi, API, keys, privacy, settings, and what to do when something doesn't work. Read it before you answer a question about HIC, or when you don't know which of its tools to use or what they can do. Read it instead of searching the source code of HIC's package.
---

# HIC

HIC (Home Inference Cluster) is a small AI platform that somebody runs at home, for themselves and the people they invite. Open models run on its own graphics cards. It has a web chat, a page to follow pi sessions (Code), and an API like OpenAI's. In pi there are its models and the package `hic-core`.

## Find it

One page mostly answers a whole question. Choose it here and read it; the paths begin at the folder of this file:

- `account/admins.md`: Admin settings: people, invites, passwords, requests, model, prices, nodes, node offline, log, public links.
- `account/privacy.md`: What is stored and how long, can admins read chats, training, deleting, backups, what data is sent out of HIC, the location.
- `account/settings.md`: Every setting (dark mode, voice, time zone, notifications), password, sign in or out, login trouble, accounts.
- `account/usage-and-electricity.md`: Usage statistics: tokens, cache rate, first token, cost; power use and electricity in kWh, efficiency, who sees it.
- `api/errors-and-limits.md`: API limits (requests at once, size, tokens), empty answers, what to do for each error (400, 401, 429, 503).
- `api/using-the-api.md`: API for programs and editors: base URL, key, example, endpoints, JSON, tools, pictures, streaming, artifacts.
- `basics/models.md`: HIC's models, how to change the model, effort (thinking), context, longest answer, pictures, what it costs.
- `basics/speed.md`: Why HIC is slow or waits: slots, time slicing, queue; tokens per second, watts and temperature shown in pi.
- `chat/artifacts-and-sharing.md`: Artifacts: keep a file, versions, restore, limits, pi's folder for them. Share by link, stop sharing.
- `chat/files-and-tools.md`: Uploads (which files, size limits), files the model makes, Python, web search, pictures and widgets.
- `chat/using-the-chat.md`: Send, stop, edit, branch, effort, search, incognito, its questions, location, read aloud, delete, memory, phone, what it can't do.
- `pi/code-page.md`: Follow pi with /remote-control: what the Code page can do, RC ON and its colors, notifications.
- `pi/scheduled-jobs.md`: Scheduled jobs (cron) in pi: check something at set times or every few minutes, how a run ends, run_decide errors, jobs that fail.
- `pi/setup.md`: Connect or install HIC in pi or opencode, update, change the API key, uninstall, where files are, web search.
- `pi/subagents-and-workflows.md`: Subagents in pi: fresh or branch, workflows, how many at once, kinds, writing to one, keeping one ready, interrupting, stopping.
- `pi/tools-and-commands.md`: HIC's tools in pi: background commands, watching logs with monitor, notify, artifacts; missing tools, / commands, limits.
- `problems/chat.md`: No answer, waiting, cut off, files, the location, broken links, signing in, the Code page and missing notifications.
- `problems/pi.md`: Setup script, 401, missing tools or models, RC OFFLINE, remote control, subagents, long conversations, opencode.

Not sure which one? Search all of them, with one or two plain words:

```sh
grep -rin "time slicing" "<folder of this file>" --include="*.md"
```

## When you answer

- Say only what was asked for, in your own words. What isn't there you don't know: say so, and don't guess from other products.
- Numbers that somebody can change are given as they are at first. The models here, with their context and prices: `~/.pi/agent/models.json`. How busy the server is: the line below pi's editor, which only the user sees.
- Never read, show or ask for an API key. pi keeps it in `auth.json`: don't open that file.
- How to use a tool well is in the skills `subagents`, `background-commands`, `artifacts` and `hic`.
- The code and longer documentation: https://github.com/AlexZihaoXu/home-inference-cluster-v1
