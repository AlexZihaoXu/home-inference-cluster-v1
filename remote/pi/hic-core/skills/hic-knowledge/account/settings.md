# Settings, signing in and accounts
Every setting (dark mode, voice, time zone, notifications), password, sign in or out, login trouble, accounts.

Open Settings with the gear at the bottom left of the sidebar. A click on the name beside it has "Sign out" (log out) for this device. Settings has a search field. The address is `/settings/` and one of `general`, `account`, `notifications`, `usage`, `keys`, `shared`. Admins see more: `account/admins.md`.

## General

Saved in this browser, except where it says otherwise.

| Setting | What it does | At first |
|---|---|---|
| Color mode | System, Light or Dark (dark mode) | System |
| Theme, Accent | a set of colors, and the color of buttons and links | Default theme, its own accent |
| Reset to defaults | puts these three back | |
| Model | shows which model writes the replies in the web chat. Only an admin can change it | |
| Widgets | calculators, charts, maps, quizzes and small apps inside answers | on |
| Voice | who reads answers aloud, in English. Only there if the server has voices | |
| Even pace | text comes at a steady speed, a few seconds behind, when replies take turns | on |
| Even pace for API keys | the same for pi and other programs. Saved in the account | on |

## Account

- **Name:** how the person is shown in HIC, at most 80 characters.
- **Email:** what they sign in with. It can't be changed here.
- **Time zone:** the model in the web chat is told the date and time in it. Until one is chosen, the device's counts.
- **Password** (only on servers with passwords): "Change" asks for the current one. At least 10 characters. Other devices are signed out, API keys go on.
- **Sign out everywhere:** on all devices, this one too.

Only an admin can delete an account.

## Notifications

They tell about chats and pi, and admins about nodes.

- **This device:** turns them on for this browser, which then asks for permission. "Send a test" tries it. On an iPhone or iPad (iOS 16.4 or newer), HIC must first be added to the Home Screen and opened from there.
- **Answers:** in a chat, one that took 15 seconds or more is ready or stopped with an error, and nobody looks at that chat.
- **Questions:** pi has waited 10 seconds for an answer. **Errors:** pi stopped with an error after a minute or more. Both only with `/remote-control` on.
- **Messages from pi:** what pi, also when long work is done, or a program with an API key, writes to the person. Also without remote control.
- **Node offline** (only admins): a node's model can't be used for a minute and no admin wanted that, and when it's back.
- **Show names:** off hides those of chats, sessions and nodes on the lock screen. Messages from pi are always shown in full.
- **Your devices:** the list, with "Remove". At most 20.

At first all kinds and the names are on. None comes for a session that is open on a screen just then, or on a device that signed out or didn't open HIC for 30 days.

## Usage, API keys, Shared links

- **Usage:** own tokens, requests and kWh. See `account/usage-and-electricity.md`.
- **API keys:** make, rename and delete keys, at most 20. A key is shown only once. Also there: the address, an example, the setup command for pi and opencode.
- **Shared links:** every file and artifact that is shared. "Turn off" is for good. Its menu has "Who can open it" and "Copy link". At most 200 links, with 50 people each.

## Getting an account

There is no open registration. An admin has to let the person in. A server uses either passwords or Google, not both.

- **Passwords:** the admin adds the person and gives them a temporary password. At the first sign-in they choose their own. Until then nothing else works, API keys neither.
- **Google:** the admin puts the Google address on a list. HIC sends no invitation mail, so the admin passes on the link.

## When signing in (login) fails

| Problem | What to do |
|---|---|
| Forgot the password | Ask an admin for a new temporary password |
| "Too many wrong tries" | After 5 wrong tries there is a wait, up to 15 minutes |
| "This account is disabled" | Ask an admin |
| Google's window doesn't open | Allow pop-ups and cookies for HIC, and try without an ad blocker |
| "You're not on the list." | Use the Google address that was invited, or ask an admin to add this one |
| Signed out by itself | After 30 days without use, 180 days at the latest, after a password change on another device, or when an admin made a new password, disabled the account or took it off the list |
