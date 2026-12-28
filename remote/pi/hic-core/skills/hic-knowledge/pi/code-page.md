# The Code page: pi from the phone or browser
Follow pi with /remote-control: what the Code page can do, RC ON and its colors, notifications.

## Turn on remote control

1. In pi, on the computer, type `/remote-control`, or `/remote-control NAME` to name it. Only the user can type it.
2. Open HIC and switch from Chat to **Code** at the top of the sidebar (address `/code`). It must be the HIC account that the API key in pi belongs to.

It needs HIC's package (`pi/setup.md`). pi must keep running.

**Stop:** `/remote-control-off` in pi, or "Turn off remote control" in the session's menu in the list (right click or long press).

- HIC sees nothing of a session before that command, and it's never on by itself. Only `/new` in a session with remote control, typed in pi or on the Code page, takes it along: the new one has it too, and the page goes there.
- It is on again when the session is reopened (`pi -r`, `pi -c`, `/resume`), until it's turned off.
- At most 10 sessions of one person can be live at a time.

## What the page shows and does

- **The list:** sessions by computer, with states such as "Working", "Your turn", "Finished 8 min ago", "Stopped", "Failed". Gray ones are offline: they can't be opened, only removed from the list.
- **Live:** answers, thinking, commands with output, to-do list ("!": blocked, with the reason), how full the context is.
- **Write to pi**, also while it works: it reads the message after the current step. **Interrupt**, at the waiting message, stops that step so that pi reads it at once. The Stop button ends pi's work.
- **Files along with a message:** up to 20, 30 MB together. They are saved in a temporary folder of the computer and cleared after about 3 days.
- **Answer pi's questions** with buttons or own words.
- **Commands:** `/compact`, `/thinking`, `/model`, `/name`, `/new`, `/reload` (since package 1.27.0, once pi is done working), and those of extensions, prompts and skills. Those that need pi's screen, such as `/resume`, `/ps` and `/hic`, only work in pi itself.
- **Activities** (top right, once there are some): subagents, commands, monitors and scheduled jobs. Watch them, stop them, write to a subagent.
- **Files** (top right): look at the session's folder, find files, see what pi changed, copy. Pictures, GIFs, videos and sounds are shown and played. It is read only.
- **Download any file**, of any size: the arrow at the top of an open file, or right click (long press on a phone) on it in the list. Not whole folders. Needs package 1.30.0: run "Update", then `/reload`.
- Password and key files such as `.env` can't be opened or downloaded. In other texts, passwords and keys that are found are replaced by `[hidden]`, also in the download.
- **Pictures** that pi looks at, such as a screenshot, appear in the conversation. `localhost:3000` on the computer doesn't open on the phone: ask pi for a screenshot or an artifact.

## What remote control means

- Only the owner sees their sessions, not admins.
- Whoever is signed in to HIC as that person can run commands and change files on that computer. So sign out on other people's devices.
- HIC doesn't store the conversation, only the session's name, folder, computer and when it was last seen.
- Common forms of passwords and keys are hidden before they leave the computer, but not every form is caught.

## RC ON in pi's first line

| Shown | Color | Meaning |
|---|---|---|
| `RC ON: name (32ms)` | green | On; the time is the way to HIC and back |
| the same with 300 ms or more, or `(no answer)` | yellow | Slow connection |
| `RC CONNECTING` | yellow | Connecting |
| `RC OFFLINE` | red | No connection for 30 seconds. pi keeps trying and goes on working |

## When HIC restarts

The page says "Reconnecting…" and comes back by itself. pi waits meanwhile and goes on (from 1.28.0): one line in the conversation says "HIC was back after 14 s". More: `problems/pi.md`.

## Find such a session again in pi

In pi's list (`pi -r` or `/resume`), a session that had remote control has `(remote 01234567-89ab)` behind its name, from 1.23.1. `pi --session 01234567-89ab` opens it directly. The gold color only means that it has a name. One that had it before 1.23.1 gets the mark when it's on again.

## Notifications

**Turn on:** in HIC, Settings, Notifications, switch on "This device" and allow it in the browser. Do it on each device. On iPhone and iPad (iOS 16.4 or newer), first use Share, "Add to Home Screen", and open HIC from there.

| Kind | Comes when |
|---|---|
| **Questions** | pi has waited 10 seconds for an answer or permission |
| **Errors** | pi worked for a minute or more, then stopped with an error |
| **Messages from pi** | pi sends one itself, for example when long work is done, or you asked it to ("tell me when the tests pass"). Needs `hic-notify` |

- HIC doesn't tell by itself that pi is done: its agent decides that.
- All three are on at first. "Show names" is on too: turn it off to keep names off the lock screen.
- Questions and errors only come from sessions with remote control. Messages from pi also come without `/remote-control`.

**None came?** Usual reasons:

- The session was open and visible on some screen.
- The work took less than a minute, even if it failed, or the user stopped pi.
- pi had sent its own message less than a minute before.
- Remote control isn't on for the session, or that kind is off.
- The user is signed out on that device, or the browser or phone blocks notifications.
