# Artifacts and share links
Artifacts: keep a file, versions, restore, limits, pi's folder for them. Share by link, stop sharing.

## File or artifact

- A **file** of the web chat belongs to one chat and is deleted with it. A file that pi makes is in a folder on the user's computer.
- An **artifact** is a text the user keeps: a page, report, plan or script. All are in one list, whichever chat or pi session made them, and stay until the user deletes them.
- The list is the page **Artifacts** in the sidebar, and the button **Artifacts** at the top right of chats and pi sessions.

## Make and change one

- **User:** "Save to artifacts" in the menu of a file that was made in a chat.
- **Model in the web chat:** ask it to save or update an artifact. It can list, open and publish them.
- **pi:** ask it to make or update an artifact. Its tool is `artifact` with `publish`, `list` and `get`.
- **Programs** with an API key: `/v1/artifacts` (`api/using-the-api.md`).

| Who | Publish, update, read | Rename, restore, share, delete |
|---|---|---|
| User on the page | yes | yes |
| Model in the web chat, pi | yes, when asked | no |

A new title can come with an update. Sharing and deleting are always left to the user.

## Where pi puts the files: .artifacts

- In the project's folder, one folder for each artifact, with all it's made from: `.artifacts/speed-report/speed-report.html`. A file that is part of the project, such as `docs/report.md`, stays where it is.
- `.artifacts/` stays out of git: pi puts a `.gitignore` into it. For drafts in git, make that file empty. The folder can be deleted, as HIC has every version.
- **Change the place by telling pi:** "Put this one into `drafts/`", or for good "Always put artifacts into `drafts/`". pi then writes a line into the project's `AGENTS.md`, or for all projects into `~/.pi/agent/AGENTS.md`, and new sessions follow it. It has to be inside of the session's folder.

## Versions

- Each update makes a new version. It says when, from where (chat, pi session, saved by the user, API key) and how many lines changed. The same text again makes none.
- "Restore" brings an old text back as a new version. Nothing is lost by it.
- Nobody overwrites a newer version unseen. A model that worked from an older one is refused and has to open the newest first. A user who saves a file is asked: "As a new artifact" or as the next version.

## Limits

- Only texts (HTML, Markdown, SVG, CSV, code), up to 2 MB. No pictures, PDFs or Office files.
- 500 artifacts and 256 MB for each person, old versions included. The newest 200 versions of each are kept.
- Incognito chats have no artifacts: download the file instead.
- **Delete** removes the artifact with all versions and its link. It can't be undone. Copies in chats stay.

## Share a link

Open the file or artifact and press **Share**, or use its menu. It counts at once:

- **Only you:** no link. This also turns off a link for good; sharing again makes a new one.
- **Chosen people:** up to 50, added by the mail address of their HIC account. They have to sign in.
- **Anyone with the link:** no account needed. An admin can turn this off for everyone (Settings, Server, "Public links"); such links then open only for their owner.

"Copy link" gives an address like `YOUR-SERVER/s/…`. With **"Turn off after 24 hours"** the link ends by itself; switch it off again to keep the link.

A link like `YOUR-SERVER/d/…` is something else: the model made it to download one file. It ends after 24 hours and opens only for the user it was made for, signed in.

| | What the link shows |
|---|---|
| File of a chat | the file as it was when shared, until the user presses "Update" |
| Artifact | always the newest version, unless "Stay on version …" is on in the Share window |

Visitors see the title, file name and text, and can copy and download it. They don't see the chat or other versions.

**Can't be shared:** whole chats, files the user uploaded, pictures, Excel, Word, PowerPoint and PDF files, files of incognito chats. For an uploaded text, ask the model to make a copy and share that.

## Stop sharing: turn a link off

- **Settings, Shared links** lists all links of the user (up to 200), each with "Turn off". Its "…" has "Who can open it" and "Copy link".
- A link also ends when its file, chat, artifact or account is deleted. It survives a rename.
- Who opens a link that ended reads "This isn't available".

## Common questions

- **"I changed it, but others see the old one":** for a file, press "Update" in the Share window. For an artifact, look if "Stay on version …" is on. Visitors have to reload the page.
- **"Show something from pi on my phone or to others":** ask pi to publish it as an artifact, open it in HIC, and press Share.
