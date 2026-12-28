# Notifications

HIC can tell you on your phone and your computers when an answer is ready or pi needs you, also when no page of HIC is open.

- **An answer in a chat is ready,** or stopped with an error: when it took 15 seconds or more, and you aren't looking at that chat. It says which chat it is.

- **pi asks something** and waits for your answer: after 10 seconds, if you haven't answered by then.
- **pi stopped with an error,** after working for a minute or more.
- **A message from pi itself,** with the extra **Notifications** (`hic-notify`). Its agent sends you one when it wants your attention: "The tests fail: 2 in login". That is also how you hear that pi is done: its agent knows best what is worth telling, so HIC doesn't say it as well.
- **For admins: a node is offline,** when its model couldn't be used for a minute and no admin wanted that; and that it's back, with how long it was
  away. [More](#nodes-for-admins)

A click opens the chat or session, or the nodes in the settings.

## Turning them on

In **Settings, Notifications**, on each device that should get them: turn on the switch, and the browser asks if it may. The test button shows at
once whether it works. On an iPhone or iPad, HIC has to be on the Home Screen first (Share, Add to Home Screen) and be opened from there.

The same page has the list of your devices, a switch for each kind (that about nodes only for admins), and one for names. What you change there holds for all of
your devices, and at once. At first all of them are on.

**When none comes:**

- You are at that chat or session on some screen: you see it anyway. A page in the background doesn't count, nor one where nobody moved the mouse, typed or touched the screen for 2 minutes. If you ask pi for a notification, it can send that one all the same.
- You stopped it yourself, or it was quick: an answer in a chat under 15 seconds, or pi under a minute. The time pi waited for your answers doesn't count as work.
- pi is done and its agent didn't send one. Ask it to, or install `hic-notify` if it hasn't the tool.
- It goes on: pi by itself within 5 seconds, or you with the next message in the chat.
- pi's agent sent you a message less than a minute before. One is enough.
- Remote control isn't on for the session. Questions and errors of pi need `/remote-control` ([remote-sessions.md](remote-sessions.md)); a message from the
  agent comes from every session of a pi that is set up with your key.
- You signed out on that device, or weren't in HIC there for 30 days. **A device gets notifications as long as you're signed in on it.** Turn them on
  again there.

A newer notification of the same kind from the same session takes the place of the older one. A device that was off still gets them when it's
back: questions and messages for 4 hours, answers, errors and nodes for a day.

### Nodes, for admins

"Attic is offline. Its model can't answer. Low memory: it starts again by itself." And later: "Attic is back. It was away for 36 min."

- It comes when a node can't be reached, refuses HIC, or its engine stopped with an error or [by its watchdog](node-api.md#9-watchdog), and that lasted
  60 seconds. A model that is being loaded has 5 minutes, so a restart that comes back is never told, whoever began it.
- None comes when an admin paused or removed the node, or stopped its engine, also if the machine is turned off afterwards. A restart by an admin that
  fails is told.
- Several nodes are one notification, for example when this server has lost its network: "3 nodes are offline". They wait up to 45 seconds for each other
  before it says that they're back.
- There is only ever one of them on a device: "back" takes the place of "offline".
- If all of HIC is down, nobody can send one: this server is what notices.

## What others can see

- **On a locked screen** stands what the notification says. That is also what the chat or session is called, unless you turn names off: then it only says "Your answer is ready" or "pi needs your answer". An incognito chat is never named.
  A message from pi's agent is shown as it was written; pi is told not to put secrets into it. If you don't want that, turn that kind off.
- **The browser's maker** brings the notifications to your device (Google, Apple, Mozilla or Microsoft). They can't read them. They
  see that something came for this browser, when, about how long it is, how urgent, and from which HIC.
- **HIC keeps none:** not in its database, a log or a backup. It keeps your devices (the address and key that the browser gave, the name, when it was
  added and when the last one arrived) and your switches.
- Only you see and change your devices. A device goes when you sign out there or everywhere, with a new password (but for the browser where you
  changed it), and when the account is disabled or deleted.

## For pi, and other programs with a key

pi's package has two tools: `notify` sends a message, `notification_settings` says what you have turned on right now. An agent can't change any
of it. Any program with one of your API keys can do the same:

```sh
curl https://YOUR-SERVER/v1/notifications -H "Authorization: Bearer YOUR_KEY" -H "Content-Type: application/json" -d '{"message": "The backup is done"}'
# {"sent": true, "devices": 2}
```

| | |
|---|---|
| `GET /v1/notifications` | `{devices: N, kinds: {chat_done, pi_question, pi_error, pi_message}, names, can_send, why}`: whether a message would go out now; if not, `why` is `off` or `no_device`. It can change at any time |
| `POST /v1/notifications` | `message`: one line of 1 to 200 characters. `session: {id, device}`, only for pi: its own ids, as in `hello` ([remote-sessions.md](remote-sessions.md)). `anyway: true`: also while they are at that session |

The answer is `{"sent": true, "devices": N}`, or `{"sent": false, "why": …}`: `off` (this kind is turned off), `no_device`, `open` (they look at that session
right now) or `failed` (no device could be reached). Nothing is wrong with the program then, and trying again doesn't help.

**At most 10 in 10 minutes and 60 a day** for a person, over all their keys; then `429` with `too_many_notifications` and `Retry-After`. Those with `off`, `no_device`
and `open` don't count. Errors are as in [api.md](api.md).

## How it works

| Where | What |
|---|---|
| `web/server/src/notifications/web-push.ts` | Web Push: which addresses are allowed, the encryption, the signature |
| `…/turns.ts` | when pi needs its person, from what the hub hears |
| `…/nodes.ts` | when a node is offline or back, from what the pool knows, and the words for it |
| `…/seen.ts` | what people have on their screens |
| `…/notifications.ts` | whether one goes out, what it says, to whom |
| `…/outgoing.ts` | sends them, a few at a time |
| `…/store.ts`, `migration.ts` | devices, settings, the server's key |
| `…/routes.ts` | the addresses for the page and for keys |

**Web Push** is what all browsers have for this. The browser gives the page an address at its maker's service, a public key and a secret; the page gives them to HIC.
HIC encrypts each notification for that browser alone (RFC 8291, `aes128gcm`), signs who it is (VAPID, RFC 8292, ES256) and sends it to that address (RFC 8030).
There the page's service worker (`/sw.js`) gets it and shows it. It's written with `node:crypto`, without a library; a test has the example of RFC 8291 to the byte.

**The address comes from a browser, so it can be anything.** Only `https`, port 443 and the services of the browsers' makers are taken:
`fcm.googleapis.com`, `*.push.services.mozilla.com`, `web.push.apple.com`, `*.push.apple.com` and `*.notify.windows.com`. A redirect isn't followed, nothing of the answer is read but
its status, and it has 10 seconds. After `404` or `410` the device is removed: that browser doesn't take any more.

**The server's key pair** is made once. Its private half lies encrypted in the database, like the nodes' keys, with the server's key file
([web-nodes.md](web-nodes.md)). If that file is lost there's a new pair, and all devices are forgotten: a browser only takes what the pair it knows has signed. People
turn them on again. As its contact the server names its own address: the first of `allowed_hosts`, with `https` in the config.

**What is sent,** as JSON, encrypted: `{v: 1, kind, title, body, path, tag}`. `kind` is one of the five or `test`. `path` is where a click leads on this
site. `tag` is one for each chat or session, and kind; all nodes have one together.

| Kind | Without names | With names | Kept for the device | Urgency |
|---|---|---|---|---|
| `pi_question` | pi needs your answer | *session or folder* / pi needs your answer | 4 h | high |
| `chat_done` | Your answer is ready, or: The answer stopped with an error | *chat* / the same | 24 h | normal |
| `pi_error` | pi stopped with an error | *session or folder* / the same | 24 h | normal |
| `pi_message` | pi / *the message* | *session or folder* / *the message* | 4 h | normal |
| `node_down`, only for admins | A node is offline / *why*, or: A node is back / *how long it was away* | *node* is offline, *node* is back / the same | 24 h | high |

**When.** The hub tells `turns.ts` each state of a session with remote control, and once a second it's looked whether something is due. A question is due 10 s after it came up, an error
5 s after it. An answer in a chat is due 3 s after its end, and the first one of a chat once its title is written, 30 s later at most (`notifications.ts`). All of it is in memory. A question is known by when it came up, so a connection that broke off and is back causes nothing twice. Nodes are looked at once a second too; a node that is down is known to be so within 12 s, and back within 30 s. After a restart of the server a session's
work until then counts, and a question that is open already isn't told, as it probably was before. A node that is offline then is told (again).

**Who looks at what:** a page says what it shows, when that changes and every 30 s while it's visible and somebody is at it: the last movement of the mouse, key or touch is less than 2 minutes ago (`web/ui/src/notifications/page.ts`; the server only hears whether, not what). It's in memory only and forgotten after 75 s.

**Sending never holds up a session:** 8 go out at the same time and 200 wait; what is more is dropped. The log only says which service refused one and with which status.

**The page's addresses** (`/api`, signed in). All but the last two answer with the first one's.

| | |
|---|---|
| `GET /api/notifications` | `{key, kinds, names, devices: [{id, name, added, last_ok, here}]}`. `key`: the public one, for the browser. `here`: this login's device. Times in ms |
| `PATCH /api/notifications` | any of `{kinds: {…}, names}`. `node_down` is only there, and only taken, for admins |
| `POST /api/notifications/devices` | `{endpoint, keys: {p256dh, auth}, name}`. It takes the place of the device this login had, and of whoever had this browser before. At most 20 for a person |
| `DELETE /api/notifications/devices/ID` | |
| `POST /api/notifications/devices/ID/test` | `{sent: true}`, or an error in words for people |
| `POST /api/notifications/seen` | `{page, path, visible}`; `page`: a random id for each loaded page, as several have the same login |
