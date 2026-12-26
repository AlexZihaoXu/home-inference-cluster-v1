---
name: artifacts
description: How to publish a file to the user's artifacts in HIC, where to write its draft and how to change that place, how to update one that another session or a chat made, and what to do when publishing is refused.
---

# Artifacts in HIC

An artifact is a text the user keeps on HIC's web page: a page, a report, a plan, a script. All of them are in one list, with every version, whichever chat or pi session made them. The user opens it with the button at the top right in HIC.

**Publish** when the user asks to publish, save or share something as an artifact, or to update one. Files of the project stay files: don't publish code or notes that nobody asked for.

## Where to write it

A new artifact gets a folder of its own in `.artifacts/`, with all that belongs to it: the text, and what it's made from (data, parts, a script that builds it). Name the folder and the file after what it is, not `index.html`: HIC shows the file's name, and refuses a second artifact with the same one.

```
.artifacts/speed-report/speed-report.html
.artifacts/speed-report/numbers.csv
```

- **It stays out of git.** The tool puts a `.gitignore` into `.artifacts/` that ignores everything in it. HIC keeps every version, so nothing is lost. If the user wants the drafts in git: make that file empty.
- **A file of the project** (`docs/report.md`) is published from where it is. Don't copy it.
- **The user names another place:** use that one. For good ("always put them into `drafts/`"), also write a line into `AGENTS.md`, in the project's folder for this project, or in `~/.pi/agent/` for all of them. New sessions read it:

  ```
  Drafts of artifacts go into drafts/<name>/, not into .artifacts/.
  ```

  Keep the rest of that file, and tell the user in one line where it's written. To go back, take the line out. The place has to be inside of the session's folder, as only files from there can be published.

## One that this session made

```json
{ "action": "publish", "path": ".artifacts/speed-report/speed-report.html", "title": "Speed report" }
```

After a change, the same call with the same path makes the next version. Say what changed:

```json
{ "action": "publish", "path": ".artifacts/speed-report/speed-report.html", "note": "Added the new measurements" }
```

An `.html` file is shown as a page. It has to be complete: CSS and JavaScript inline, nothing from the network.

## One from elsewhere

Find it, save it as a new file, change that file, publish it. The tool knows then which version it's based on.

```json
{ "action": "list", "query": "trip" }
```

```json
{ "action": "get", "artifact": "artAbC123", "path": ".artifacts/trip/trip.md" }
```

Without `path`, `get` only shows the text.

If the project already has the file it was made from, name the artifact and the version that this file is based on. If you don't know which, compare with `get` first:

```json
{ "action": "publish", "path": "docs/report.md", "artifact": "artAbC123", "version": 3 }
```

## When it's refused

- **There is a newer version:** it was changed in a chat or by another session. Save the newest as a new file with `get` and `path`, make your change there and publish that file. Don't claim the newest version for a file that doesn't have its changes: they would be lost from the current text.
- **There is an artifact from a file with this name in this folder:** an earlier session made it. Update that one, unless it's something else.
- **Outside of the folder, a file for passwords, not a text, over 2 MB:** it can't be an artifact.
- **Something was replaced with [hidden]:** it looked like a password or a key. Tell the user which lines.

Nothing can be deleted or renamed from here. The user does that in HIC.
