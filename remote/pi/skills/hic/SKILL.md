---
name: hic
description: Remove HIC (models, key, session sharing) from pi, or explain /remote. Only when the user asks about HIC in pi.
---

# HIC in pi

HIC is a server with models. In pi there is its provider, and this package, which shares a session with HIC's web page.

## Explain sharing

- `/remote` shares the session that is open, or stops it. Nothing is shared before, and a new session isn't shared by itself.
- HIC passes the session through and doesn't store what is said in it. Common forms of passwords and keys are hidden before.
- Replies from the web page need a code once, which pi shows after `/remote`. `/hic` turns them off again.

## Remove it

The easiest is that the user types `/hic remove`. If they ask you to do it:

1. Run `node "<folder of this file>/../../remove.mjs" --plan`. It changes nothing. Without node, use `bun`; without either, the user has to type `/hic remove`.
2. Show what would go and ask if that's right. Do nothing without a clear yes to it.
3. Run it again with `--yes` instead of `--plan`, then tell the user what it says is left to do.

For only sharing, with the models staying, add `--plugin` both times. Don't edit pi's files yourself and never show a key.
