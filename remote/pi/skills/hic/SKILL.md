---
name: hic
description: Remove HIC (models, key, session sharing) from pi, or explain /remote-control. Only when the user asks about HIC in pi.
---

# HIC in pi

HIC is a server with models. In pi there is its provider, and this package, which shares a session with HIC's web page.

## Explain sharing

- `/remote-control` shares the session that is open; `/remote-control NAME` gives it a name too. `/remote-control-off` stops it, and so does "Stop sharing" on the page. Nothing is shared before, and a new session isn't shared by itself. A shared one that is opened again (`pi -r`) is shared again, until it's stopped.
- HIC passes the session through and doesn't store what is said in it. Common forms of passwords and keys are hidden before.
- While it's shared, whoever is signed in to HIC as the user can reply from the web page, and so use pi on this computer.
- The status line has `RC ON`, the session's name and how long the way to HIC takes: green is good, yellow slow or connecting, red not connected.

## Remove it

The easiest is that the user types `/hic remove`. If they ask you to do it:

1. Run `node "<folder of this file>/../../remove.mjs" --plan`. It changes nothing. Without node, use `bun`; without either, the user has to type `/hic remove`.
2. Show what would go and ask if that's right. Do nothing without a clear yes to it.
3. Run it again with `--yes` instead of `--plan`, then tell the user what it says is left to do.

For only sharing, with the models staying, add `--plugin` both times. Don't edit pi's files yourself and never show a key.
