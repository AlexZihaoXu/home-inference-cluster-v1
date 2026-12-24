# Artifacts

An artifact is a text that a person keeps: a page, a document, a plan, a script. Each person has one list of them, whichever chat or pi session made them. A changed artifact is still the same one: every change is a new version that says when it was made, from where, and what is different.

A chat's files are something else: they belong to the chat, are drafts, and go with it. Publishing copies the text of such a file.

| Where | What |
|---|---|
| `web/server/src/artifacts/` | tables, limits, the chat's tools, the addresses for the page and for keys |
| `web/ui/src/artifacts/` | the button, the list, the viewer, the card in a reply, "Save to artifacts" |
| `remote/pi/src/artifacts.ts` | pi's tool `artifact`; its details for pi are in `remote/pi/skills/artifacts/` |
| `web/server/src/tool-docs/artifacts.md` | what the chat's model is told |

## Who can do what

| | Make | Update | Read | Rename, restore, delete |
|---|---|---|---|---|
| The person, on the page | "Save to artifacts" on a chat's file | the same again | yes | yes |
| The model in a chat | `publish_artifact` | the same tool | `list_artifacts`, `open_artifact` | no |
| pi, with a key | `artifact`, action `publish` | the same | `list`, `get` | no (it can give a title when it publishes) |
| Programs with a key | `POST /v1/artifacts` | `POST /v1/artifacts/ID` | `GET` ([api.md](api.md#11-artifacts)) | no (title and name with an update) |

- Only the person's own artifacts are ever found, through every way.
- **An incognito chat** has none of it: its model has no artifact tools, and its files can't be saved to the list.
- The model isn't told what the person's other chats are called. The `/v1` addresses don't say it either: a version made in a chat is just "a chat" there.
- Reading an artifact asks no permission, also when another chat made it. (Reading other *chats* does: [chat-search.md](chat-search.md).)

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

## Limits

2 MB for one version, 500 artifacts, 256 MB for everything of one person, old versions included. An artifact keeps its newest 200 versions. Only text: no pictures, PDFs or Office files.

## Safety

- What a model wrote is never served as a page: the text only goes out as JSON. The page shows HTML in the same closed frame as a chat's HTML files, without access to HIC.
- pi publishes only files inside the session's folder, never files for passwords or keys (`.env`, …). What looks like a password or key inside a text becomes `[hidden]`, and pi is told. `get` never overwrites a file.
- pi's tool is only there with a key from HIC's setup script. Sharing the session isn't needed for it.

## Deleting

- **An artifact** goes with all versions, at once, and out of the backups ([web-backups.md](web-backups.md#deleted-chats)). Copies elsewhere stay: files that pi saved, and what was brought into a chat's files.
- **A chat:** its artifacts stay, and their versions say "a deleted chat"; its id and title are gone. The delete window offers to delete those that began in it too, which is off at first.
- **A key or a session:** the artifacts stay. The version then says "a deleted API key"; for a session the names stay, without the link.
- **An account** takes everything along.

## Not there yet

Sharing an artifact by a link. A chat's file can be shared; the table for that wants a chat and a file, so artifacts need a change there first.
