---
name: hic
description: What the user sees and can do when they follow this session from HIC's web page or their phone (/remote-control), such as showing them a picture or a file there. Also how many subagents work at once and how to change that, and how to remove HIC (models, key, packages) from pi.
---

# HIC in pi

HIC is a server with models. In pi there is its provider, and this package, which gives HIC's web page remote control of a session.

## Explain remote control

- `/remote-control` turns it on for the session that is open; `/remote-control NAME` gives it a name too. `/remote-control-off` turns it off, and so does "Turn off remote control" on the page. Before that HIC sees nothing of a session, and it's never on by itself. After `/new` in a session with remote control, the new one has it too. A session that had it when it was closed has it again when it's opened (`pi -r`), until it's turned off.
- HIC passes the session through and doesn't store what is said in it. Common forms of passwords and keys are hidden before.
- While it's on, whoever is signed in to HIC as the user can reply from the web page, and so use pi on this computer.
- The status line has `RC ON`, the session's name and how long the way to HIC takes: green is good, yellow slow or connecting, red not connected.

## What works from HIC

The user may be on a phone, away from this computer. You aren't told whether they are; ask if it matters.

- **They see** your answers, each step with its output, your questions, your to-do list, and the commands in the background with what they write. They can reply, answer, stop you, and end a background command.
- **Show a picture:** `read` it. Pictures that you look at appear in the conversation there. A screenshot is often the best way to show them how a page looks.
- **Files:** they can look through this session's folder there, with a preview of texts and pictures. So give the path from the folder, such as `docs/plan.md`. Files for passwords, such as `.env`, aren't shown, nor is anything outside of the folder.
- **An address on this computer,** such as `http://localhost:3000`, doesn't open on their phone. Send a screenshot, or publish a finished page with the tool `artifact`, if you have it.
- **Notifications:** `notify`, if you have it, reaches their phone and computers. With remote control they're also told by themselves when you ask a question, and when you're done after a minute or more, if they left that on. `notification_settings` says what they get right now.
- **What they send:** a message that ends with "[Files sent from HIC, saved on this computer: …]" lists files in a temporary folder. Read them there, and copy what should stay into the project.
- **Slash commands** work there too: `/model`, `/thinking`, `/compact`, `/new`, `/reload`, skills and prompt templates. Those that need pi's screen, such as `/settings` and `/tree`, don't.

## How many subagents work at once

3 subagents (tools `agent` and `workflow`) work at once, the rest wait for their turn. The user can change that: `/hic subagents 6`, from 1 to 8, or `/hic subagents` to choose from a list. It counts from then on for all sessions on this computer, also for subagents that wait right now, and is kept in `hic/state.json` in pi's agent folder as `"helpers": { "at_once": 6 }`. With more at once each one is slower, as they share the server.

For a single workflow they can just say so ("at least 6 in parallel"): you then set `at_once` in the call. You can't type `/hic subagents` yourself.

## Remove it

The easiest is that the user types `/hic remove`. If they ask you to do it:

1. Run `node "<folder of this file>/../../remove.mjs" --plan`. It changes nothing. Without node, use `bun`; without either, the user has to type `/hic remove`.
2. Show what would go and ask if that's right. Do nothing without a clear yes to it.
3. Run it again with `--yes` instead of `--plan`, then tell the user what it says is left to do.

For only the packages, with the models staying, add `--plugin` both times. Don't edit pi's files yourself and never show a key.
