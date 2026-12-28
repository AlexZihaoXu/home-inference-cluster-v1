# Privacy: what is kept, who sees what, deleting
What is stored and how long, can admins read chats, training, deleting, backups, what data is sent out of HIC, the location.

The models run on HIC's own machines. HIC sends conversations to no AI company such as OpenAI, and trains no models with them.

## What is kept, and how long

| What | Kept |
|---|---|
| Web chats, uploads, files | on HIC's server until deleted, and in its backups |
| Incognito chats | on the server while in use, deleted 10 minutes after the last use (whoever runs the server can change that). Never in a backup |
| Artifacts | until deleted, with the newest 200 versions |
| API and pi | the server stores no prompts and no answers, only numbers: when, whose key, model, tokens, times, result. These have no end date |
| pi sessions with remote control | they pass through the server and aren't stored. It keeps only name, folder, computer and dates, for at most 200 sessions of a person |
| Notifications | the text isn't stored on the server |
| Python, read aloud | run on HIC's own server, without internet, and keep nothing themselves |

**On the node** (the machine with the model): to go on quickly, it can remember conversations in memory, normally for 10 minutes, and save them on its disk. When a web chat is deleted, that goes too. **For API and pi** it goes within a day after the conversation was last used, or within about a minute when its API key is deleted (later if the node is off just then).

Stored chats aren't encrypted on the server.

## Deleting

- **A chat:** its messages, files and file links go at once and can't be brought back. Nodes remove their part within about a minute, or once they're on again. Backups on the server are cleaned within about half an hour.
- **Its artifacts stay,** unless the box for them is ticked when deleting.
- **An artifact:** all versions and its link go, from the backups too.
- **An account:** only an admin can delete it. Chats, files, artifacts, keys and links go. Usage numbers stay without the name.
- **Not covered:** copies of a backup kept somewhere else, nodes already removed from HIC, the name and address of a deleted account in older backups, and what others copied from a shared link.

Backups, if they are set up, are made daily. One for each of the last 7 days and the last 4 weeks is kept.

## Who sees what

- **Other people** see nothing, except what is shared by a link. Only the user can share; links that the model makes to download a file work for nobody else.
- **Admins** see: name, address, role, last visit, names of API keys and their last 4 characters, usage, kWh, and each request in numbers. HIC shows them no chats, titles, files, artifacts or pi sessions of others.
- **But:** on a server with passwords, an admin can set a new temporary password and sign in with it as that person. The person would notice: the old password stops working and all devices are signed out. With Google sign-in that isn't possible.
- **Whoever runs the server** controls the machine and could read all that is stored, backups too. They could also use pi on a computer with a session that has remote control.
- **The model in the web chat** can search the person's other chats only after they allow it. It never finds incognito chats.

## The location

The chat's model only learns it when the user taps "Once" or "Always in this chat". The browser rounds it to about 1 km before it is sent, unless "Exact place" was on. It is kept only in that message and goes with the chat, from the backups too. No outside service is asked for the town's name.

## What leaves HIC

- **Web search:** the search words go to a search service (Parallel, Keenable or Exa). Opened pages and photos are fetched by HIC, so the sites see HIC's address, not the person's. When a site turns HIC away, a page **that a search found** is asked for at one of those services, which learns its address; links the user wrote never go there. If the model searches for something near a shared location, the search service learns the area.
- **Addresses on a map:** places are looked up on HIC's own server. Only an address with a house number in the United States goes to the US Census Bureau's address service, which sees the address and HIC's server, not the person.
- **Notifications** go through the browser's maker (Google, Apple, Mozilla, Microsoft), encrypted. It can't read the text. On a locked screen others can read them: Settings > Notifications > "Show session names".
- **Google sign-in,** if the server uses it: Google knows who signed in.
- **pi** itself runs on the user's computer. What its web tools or other providers send doesn't go through HIC.

## pi's remote control

- HIC sees nothing of a session before `/remote-control` is on.
- Common forms of passwords and keys become `[hidden]` before anything leaves the computer. **Not all are recognized.** Files such as `.env` aren't shown.
- Whoever is signed in as the user can then use pi on that computer. Sign out on devices of others.
