# Using the web chat
Send, stop, edit, branch, effort, search, incognito, its questions, location, read aloud, delete, memory, phone, what it can't do.

## Messages and answers

- **Enter** sends, Shift+Enter makes a new line. On a phone Enter makes a new line and the button sends. Pasted text of 10,000 characters or more becomes a file. There are no other keyboard shortcuts.
- **Stop** takes the place of the send button while an answer is written. What was written stays. Nothing new can be sent there before it ends.
- An answer goes on when the page is closed; no notification comes when it's done (those are only for pi). A person can have 5 answers written at once, one in each chat.
- **Effort** (beside the message box) is how long the model thinks first: from Instant over Minimal, Low and High to Max, as far as the model has them. More is slower. A new chat starts at Low, if there is one; each chat keeps its own.
- **How it answers** follows what is asked: "teach me" and homework get a lesson, one step and one task at a time ("just tell me" gets the result); "write" gets a text that can be sent; "look into" gets several sources. Saying what one wants, and how long, always counts more.
- The model is the same for everyone; an admin chooses it. Its name is in Settings, General. It knows the date and time, in the zone of Settings, Account, or else the device's.
- HIC's buttons and texts are in English only. Messages can be in other languages.

## Edit, retry, branch

- **Edit** (pencil under an own message, to change it after sending) and **Retry** (under an answer) make another version. The old one stays: the arrows at "1/2" switch, and what followed belongs to its version. Retry uses the effort that is set now.
- **Branch in new chat** (under an answer) copies the chat up to there, with its files, into a new one.

## Numbers under an answer

New tokens read, tokens written (with thinking), speed in tok/s, time to the first token, and under the last answer the size of the whole chat (context). A phone shows only tokens and speed. A click opens "Answer details" with waiting, thinking and tool time and why it stopped.

## The list of chats

- **Search** looks through titles and messages of one's own chats.
- The "…" beside a chat has Pin, Rename, Copy link and Delete. The link only works for its owner: chats can't be shared, only files and artifacts.
- **Delete** removes the chat with all its files and their share links, and can't be undone. Artifacts that began in it stay, unless the box for them is ticked.

## Incognito

The hat at the top right of a new chat, before the first message. The chat isn't in the list or in search, and is removed after 10 minutes without activity (the server can be set to another time; the page shows it). It has no artifacts, shares no files and can't look into other chats. Files, Python and web search work.

## Looking into other chats

The model in the web chat can search other chats by words, but a card asks first: "Allow once", "Allow in this chat" or "Deny". "Ask before searching chats" in the chat's "…" takes the permission back. It never finds incognito chats, deleted chats, files, or chats of other people. pi can't search web chats.

## Questions of the model, and the location

- The model can ask something with a few choices to tap, or "Something else…" for own words. That ends its answer; it goes on after the reply. Who writes something else instead just passes the question over. The pencil on an answered question answers it again.
- **Location:** when it matters, a card asks "Share your location?": "Once", "Always in this chat" or "No". Only the area of about 1 km is sent, unless "Exact place" is on. A click on "Shared your location" shows exactly what was sent. "Ask before sharing location" in the chat's "…" takes "always" back. Without a location, the name of a town does too. Pages, widgets and pi can't ask for it.

## Read aloud

The speaker under an answer; again to stop. English only. It leaves out code blocks, tables, widgets, long formulas and sources. Settings, General, "Voice" has five voices. Text and sound stay on HIC's server and aren't kept. The model can't start or hear it. No speaker: the answer has nothing to read, or the server has no voice service running.

## On a phone

The same app, in the browser. To install it, add it to the home screen with the browser's share menu.

- **Files and artifacts** open with their buttons at the top right, or with a swipe to the left. Tabs at the bottom change between them.
- Each folder is a page of its own. A swipe to the right goes one page back, and at the first page closes it.
- **"…"** there: icons or a list, the order, a new folder. Touch and hold an item for its menu. The round button at the bottom searches; in a chat it is there from 9 files on.

## What the web chat can't do

| Wish | Instead |
|---|---|
| Draw or generate pictures | there is no image model. It can draw an SVG, make charts with Python, and show photos found on the web |
| Voice input | there is no microphone button. Answers can be read aloud |
| Remember things from one chat to the next (memory), custom instructions | there is neither: write it in the new chat, or keep it as an artifact and ask the model to open that |
| Export or share a whole chat | "Copy" under an answer, or ask the model to put it into a file |
| Work on the user's computer: files, programs, commands | pi. Its sessions can be followed on the page "Code" (`pi/setup.md`) |
| Mail, messages, reminders, work while no answer is written | not possible; it can write the text |
| Change settings, rename or delete chats, share | the user does it, with the buttons above |
| Make Word, Excel or PDF files | it writes text files, such as `.html`, `.md` or `.csv` |
