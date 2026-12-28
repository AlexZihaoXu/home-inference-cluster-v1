# Problems in the web chat and browser
No answer, waiting, cut off, files, the location, broken links, signing in, the Code page and missing notifications.

## Waiting, no model

- "In line, 2 people ahead…": each node answers 4 people at the same time (starting value), others wait. It goes on by itself. Admins: Settings, Server, "People at the same time".
- "The model is offline right now", "The model is paused right now": the message is saved. Press "Retry" when it's back. If it stays so, tell an admin.
- "The model is being loaded right now": press "Retry" in a minute or two.
- "There is no model here yet": an admin has to add a node.
- "5 replies are being written for you already": wait or stop one.
- Text comes in bursts: replies take turns. Look if Settings, General, "Even pace" was turned off.

## Answer cut off, stopped in the middle or failed

- "Cut off: the node lost the rest", "Interrupted: the server restarted", "The reply failed": press "Retry".
- "the reply reached the length limit": ask it to go on. If cut off while thinking, choose a lower effort.
- "the prompt is longer than the model's context window": the chat is too long, "Retry" doesn't help. Start a new chat with a short summary, or use "Branch in new chat" under an earlier answer.
- "This chat doesn't exist": a wrong link or an expired incognito chat. Those are removed after 10 minutes without activity (starting value), for good.

## Files

- The send button stays grey: a file is uploading or failed. Wait or remove it.
- Limits: 30 MB a file, 10 MB a picture (starting value), 20 files a message, 200 a chat, 1 GB a person. Deleting old chats makes room.
- "A file isn't here any more": unsent files are removed after an hour. Add it again.
- "It's in an older Office format": save it as .docx, .xlsx or .pptx.
- "It has no text, only pictures of its pages": a scan. The model can look at the pages.
- "only the first part could be read": upload the part that matters.

## Python and web

- "Python stopped: it took too long": code may run for 15 seconds. It has no internet. Large Excel files take longest: about 20,000 rows are the most.
- "this site doesn't let automated readers in": paste the text or upload the page. Pages that the model found by searching are then read as a copy from a search service, which may be older; a link in the user's own message isn't, because the service would see it.

## Maps

- "Maps aren't set up on this server": whoever runs the server has to add the map files (`docs/maps.md` in HIC's code).
- "This browser can't draw the map": it needs WebGL. Turn on graphics acceleration in the browser's settings, or use another browser.
- "Not on the map: …": the model gave no usable place for it. Ask it to look the place up, with its town.
- A pin in the wrong place, or a place "not found": say the town, or the address. HIC knows streets, not house numbers (except in the United States), and outside the area with streets only towns, large parks and waters.

## The location isn't shared

- "The browser wasn't allowed to share it": allow it for HIC's address in the browser's settings, and the location for the browser in the device's settings. Then tap again.
- "couldn't tell where it is", "took too long": try again, outside or with Wi-Fi on.
- "only share the location over https": open HIC at its https address.
- An iPhone may ask each time when HIC is on the home screen. That's normal.
- Always possible: write the town's name in the card.

## Shared links

- "This isn't available": the link is wrong or turned off, the file is gone, or it's for chosen people. Sign in with the right account, or ask the owner.
- "The admin has turned off links for anyone": share with "Chosen people", who sign in.
- "This link has ended, or isn't yours" (an address with `/d/`): download links work for 24 hours and only for the account they were made for. Download the file from its card in the chat, or ask for a new link.
- A shared file shows an old state: press "Update" in its share window.

## Signing in (login)

A server uses either passwords or Google.

- "Your session has ended": after 30 days without use, 180 days at most, a changed password, or "Sign out everywhere".
- Forgotten password: an admin makes a temporary one in Settings, People.
- "Too many wrong tries": wait, up to 15 minutes.
- "You're not on the list": an admin adds the exact Google address in Settings, People.
- Google's window doesn't open: allow pop-ups and cookies, turn off the ad blocker.

## Code page

- A session is missing: type `/remote-control` in pi. The API key in pi must belong to this account.
- "The connection to … is gone": the computer sleeps or is offline.
- "pi was closed on …": open the session again there (`pi -r`). Its remote control is on again by itself.
- "This may not have arrived": look at the conversation before sending again.
- "update HIC on …": run the command in Settings, API keys there again, choose "Update", then `/reload` in pi.
- "This file isn't shown here, as it may hold passwords or keys": open it on the computer.
- `localhost` doesn't open on a phone: ask pi for a screenshot or an artifact.

## Notifications don't come

They are for chat answers that take 15 seconds or more, and for pi.

1. Turn on Settings, Notifications, "This device", on each device. Then "Send a test".
2. "They're blocked here": allow them in the browser's and device's settings.
3. iPhone, iPad: iOS 16.4 or newer. Use Share, "Add to Home Screen", and open HIC from there.
4. Check "Answers" for chats, and "Questions", "Errors" and "Messages from pi". Questions and errors need remote control on (`/remote-control` in pi). That pi is done, its agent says itself with the package `hic-notify`: ask it to.

None comes while that chat or session is open on a screen, when you stopped it, or for a question answered within 10 seconds.

**Still wrong:** reload the page, then tell the admin the exact message and the time.
