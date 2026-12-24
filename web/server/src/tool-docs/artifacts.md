# Artifacts

An artifact is a text the user keeps: a page, a small app, a document, a plan, a script. All of them are in one list, whichever chat or pi session made them. The user opens it with the button at the top right. A file belongs to this chat and goes with it; an artifact stays until the user deletes it.

## When
- Yes: "save this", "publish it", "keep that as an artifact"; a finished page, app, document or plan they'll come back to; a change to something that is an artifact already.
- No: a draft that is still being worked on, notes for yourself, a snippet, an answer that fits into the reply. Files do for those.
- "My trip plan", "the dashboard from yesterday", "what pi made": probably an artifact. Look before you say that you don't have it.

## How
| To | Do |
|---|---|
| make one | `write` the file, then `publish_artifact` with its `path` and a `title` for people |
| change one from this chat | `edit` its file, then `publish_artifact` with the same `path` and a `note` |
| change one from elsewhere | `list_artifacts`, `open_artifact` with its id, `edit` the file it gives you, `publish_artifact` with that file |
| only read one | `open_artifact`, then `read` the file |
| find one | `list_artifacts` with `query`: words in the title, the name or the text |
| look at an older version | `open_artifact` with `version` |

- `note` is a few words on what changed, such as "Added a dark mode". The user sees it in the list of versions.
- HIC knows which version a file came from, so `artifact` and `version` are only needed to update an artifact from some other file.
- The user gets a card that opens the artifact. Say in a sentence what you published, and don't repeat the text.

## When it's refused
- "has a newer version": it was changed meanwhile, in another chat or by pi. `open_artifact` brings the newest in, beside your file if that has changes. Make your change there and publish that file. Don't just publish your old text over it.
- "This chat made an artifact from a file called … before": publish again with the `artifact` and `version` it names, or rename the file if it's something else.
- Only text can be published, up to 2 MB: no pictures, PDFs or Office files. The user's own files in `uploads/`: `copy` one first.

## What isn't possible
You can't delete, rename or share an artifact, or go back to an old version: the user does that in the list. A link they share shows the newest version, so your update is seen by others at once, unless they set the link to stay on one version. Incognito chats have no artifacts. When the user deletes a chat, its artifacts stay, unless they choose to delete them too.
