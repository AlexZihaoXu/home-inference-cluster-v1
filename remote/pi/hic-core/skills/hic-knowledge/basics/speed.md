# Speed, slots and waiting
Why HIC is slow or waits: slots, time slicing, queue; tokens per second, watts and temperature shown in pi.

## Slots and taking turns

- **Node:** a machine with a graphics card that runs the model. There can be several.
- **Slot:** a place on a node for one conversation. As many answers are written at the same moment as there are slots. Sizes can differ: a long conversation only fits into a large slot. An admin sets number and sizes (Settings > Nodes). The example setup has 2 of 307,200 tokens.
- **Time slicing (taking turns):** with more requests than slots, each answer writes a part (2,048 tokens at first; admins: Settings > Server > "Slice length"), then the next one goes on. Everybody is slower, nothing is lost. It also happens with free slots, when several long conversations need the few large ones.
- **Fairness:** people take turns, not requests. While others wait, somebody's many chats, pi sessions and subagents together get no more than one chat of somebody else.
- **Waiting in line:** each node answers 4 people at the same time at first (admins: Settings > Server > "People at the same time"). The next one waits until one of them has no answer left to write.

In the web chat, "Waiting for its turn…" means that others are writing, "In line, 2 people ahead…" or "Next in line…" that it waits in line, and "Reading…" that the model reads the conversation before its first word.

## The numbers in pi and on the Code page

In pi they are at the right end of the first line below the editor, also without remote control. On the Code page they are above the reply box while pi or one of its subagents works, there with the bars alone for the slots; a click or tap on that line says all of it in words. Example, in pi:

`62 tok/s  450 W  78°C  ▌▌▌▌ 1/4 slots`

| Part | Meaning |
|---|---|
| `62 tok/s` | tokens per second: how fast one answer is written at the moment (the last half second), without waiting. 0 when nothing is written. With time slicing your own text comes slower |
| `450 W` | what the whole machine draws from the wall, partly estimated |
| `78°C` | temperature of the hottest part of the graphics card. Orange above 85, red above 90 |
| `1/4 slots` | requests there now (running and waiting, everybody's), then the number of slots. `9/4` means 9 requests for 4 slots |
| bars | one for each slot (none with more than 8). Gray: free. Green: in use. Yellow: all are in use. Red: requests take turns |
| `model starting`, `model offline` | no answers right now: the model is loading, or no node can be used |

- `(time slicing)` behind the slots: requests take turns now.
- No numbers: another provider's model is chosen, HIC can't be reached, or pi lacks the package `hic-core`.
- **Context ring** (Code page, right end), such as `19%`: how full the model's context is; a click or tap says how many tokens. Blue, yellow from 75%, red from 90%.
- **Web chat:** tok/s and the time to the first token are under each answer. A click there opens "Answer details", with the wait for its turn.

## Why it's slow, and what helps

| Cause | How to notice | What helps |
|---|---|---|
| It thinks for long | thinking runs on, no answer yet | less effort: Low, Minimal (if it's there) or Instant in the web chat, `low`, `minimal` or `off` in pi |
| Others are writing | `(time slicing)`, red bars, "Waiting for its turn…" | try later |
| Your own subagents in pi | 3 work at once unless changed, at most 8 | fewer at once: `/hic subagents 2` |
| It reads much first | "Reading…", long time to the first token | see below |
| The conversation is long | the context bar | `/compact` in pi, or a new chat. A shorter one fits into more slots |

**Reading:** normally the model still knows the conversation and reads only what is new. After a change near the beginning (other tools or instructions, an early message edited) it reads again from there on, and all of it when the node no longer has the conversation. With a long one that takes a while, once.

**Text comes steadily but some seconds late:** while answers take turns, "Even pace" holds text back a little, so that it doesn't come in bursts. It is on at first. To turn it off: Settings > General > "Even pace" (web chat, for this browser) or "Even pace for API keys" (pi and programs).
