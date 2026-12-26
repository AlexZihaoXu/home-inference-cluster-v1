# Artifacts

An artifact is a text that a person keeps: a page, a document, a plan, a script. Each person has one list of them, whichever chat or pi session made them. A changed artifact is still the same one: every change is a new version that says when it was made, from where, and what is different.

A chat's files are something else: they belong to the chat, are drafts, and go with it. Publishing copies the text of such a file.

| Where | What |
|---|---|
| `web/server/src/artifacts/` | tables, limits, the chat's tools, the addresses for the page and for keys |
| `web/ui/src/artifacts/` | the page `/artifacts`, the button with the list beside a chat, the viewer, the card in a reply, "Save to artifacts" |
| `remote/pi/hic-artifacts/src/artifacts.ts` | pi's tool `artifact`; its details for pi are in `remote/pi/hic-artifacts/skills/artifacts/` |
| `web/server/src/tool-docs/artifacts.md` | what the chat's model is told |

## Where they are

- **The page "Artifacts"**, `/artifacts`, in the sidebar of both Chat and Code: all of them, the last changed first, with a search. One that is opened shows beside the list, or over it on a phone, where a swipe to the right goes back to the list. Whoever comes from Code keeps Code's sidebar there.
- **The button at the top right** of a chat or session shows the same list beside it, without leaving.
- `/artifacts/ID` opens one on the page. pi gives this address.

## Who can do what

| | Make | Update | Read | Rename, restore, share, delete |
|---|---|---|---|---|
| The person, on the page | "Save to artifacts" on a chat's file | the same again | yes | yes |
| The model in a chat | `publish_artifact` | the same tool | `list_artifacts`, `open_artifact` | no |
| pi, with a key | `artifact`, action `publish` | the same | `list`, `get` | no (it can give a title when it publishes) |
| Programs with a key | `POST /v1/artifacts` | `POST /v1/artifacts/ID` | `GET` ([api.md](api.md#11-artifacts)) | no (title and name with an update) |

- Only the person's own artifacts are ever found, through every way.
- **An incognito chat** has none of it: its model has no artifact tools, and its files can't be saved to the list.
- The model isn't told what the person's other chats are called. The `/v1` addresses don't say it either: a version made in a chat is just "a chat" there.
- Reading an artifact asks no permission, also when another chat made it. (Reading other *chats* does: [chat-search.md](chat-search.md).)

## Where pi writes them

From the package 1.21.0. pi makes a new artifact in a folder of its own inside of the project, with everything it's made from:

```
.artifacts/speed-report/speed-report.html
.artifacts/speed-report/numbers.csv
```

- **It stays out of git:** with the first one that is published, or saved with `get`, pi puts a `.gitignore` into `.artifacts/` that ignores everything in it. The project's own `.gitignore` isn't touched. HIC has every version, so the folder can be deleted at any time; pi then gets the text back with `get`. To have the drafts in git, make that file empty: a file that is there stays as it is.
- **A file of the project**, such as `docs/report.md`, is published from where it is.
- **To have them elsewhere, tell pi:** "Put this one into `drafts/`", or for good: "Always put artifacts into `drafts/`". pi then writes a line into the project's `AGENTS.md`, or for all your projects into `~/.pi/agent/AGENTS.md`. New sessions follow it. "Put them back into the usual place" takes the line out. The place has to be inside of the session's folder: pi publishes nothing from elsewhere.

## Versions and where they come from

Each version keeps its whole text, its file name, a note on what changed, the lines added and removed, and its source:

| Source | Kept | Shown |
|---|---|---|
| `chat` | the chat and the reply | the chat's title as it is now, with a link |
| `session` | computer, folder, the session's name and id, the key | those names, with a link while the session is on the Code page |
| `hand` | the chat of the saved file, or the version that was restored | "Saved by you from the chat …", "You restored version 2" |
| `key` | the key | the key's name as it is now |

- A computer's, session's and folder's name are kept as they were then, so they stay when the session leaves the Code page.
- **Nothing is overwritten silently.** An update names the version it was made from. If there is a newer one, it's refused: a model is told to look at that one first, and the person is asked on the page.
- HIC remembers which file belongs to which artifact (the table `artifact_files` for a chat's files, entries in the session for pi's), so publishing the same file again is its next version.
- The same text again makes no version. Renaming makes none either. Restoring an old version makes a new one, so nothing is lost by it.

## Sharing

Share, on an open artifact and in the menu of the list, makes a link: for anyone who has it, or for chosen people, who sign in. It's the same window and the same kind of link as for a chat's file.

- **The link shows the newest version**, also when pi or a chat changes the artifact later. The window says so. A visitor who has the page open sees the change at the next visit or reload. If a version is of another kind, such as HTML after Markdown, the page follows.
- **"Stay on version 3"** keeps a link on the version that is the newest at that moment, with its title and file name of then. When there is a newer one, or another title, the window offers Update.
- **A visitor gets the title, the file name and the text**, nothing else: not where it came from, no notes, no other versions, no ids. HTML runs in the same closed frame.
- One link for each artifact, 200 for each person, files included. Settings, Shared links, lists them all.
- A link ends when it's turned off, or with the artifact or the account. Deleting the chat where the artifact began doesn't end it.
- Only the person shares, on the page. The models have no tool for it, and there is nothing for it under `/v1`.

## Limits

2 MB for one version, 500 artifacts, 256 MB for everything of one person, old versions included. An artifact keeps its newest 200 versions, and the one that a shared link stays on. Only text: no pictures, PDFs or Office files.

## Safety

- What a model wrote is never served as a page: the text only goes out as JSON. The page shows HTML in the same closed frame as a chat's HTML files, without access to HIC.
- pi publishes only files inside the session's folder, never files for passwords or keys (`.env`, …). What looks like a password or key inside a text becomes `[hidden]`, and pi is told. `get` never overwrites a file.
- pi's tool is only there with a key from HIC's setup script. Remote control isn't needed for it.

## Deleting

- **An artifact** goes with all versions and its shared link, at once, and out of the backups ([web-backups.md](web-backups.md#deleted-chats)). Copies elsewhere stay: files that pi saved, and what was brought into a chat's files.
- **A chat:** its artifacts stay, and their versions say "a deleted chat"; its id and title are gone. The delete window offers to delete those that began in it too, which is off at first.
- **A key or a session:** the artifacts stay. The version then says "a deleted API key"; for a session the names stay, without the link.
- **An account** takes everything along.
