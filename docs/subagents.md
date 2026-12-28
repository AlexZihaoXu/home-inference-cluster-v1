# Subagents

For pi with the package `hic-core` (1.15.0 and newer) and its extra **Subagents** (`hic-subagents`, a package of its own since 1.22.0), with remote control or without. pi can give a piece of work to a subagent: another
agent, mostly with a fresh context, which works on its own and gives back only its answer. A search through hundreds of files then costs the main
conversation a few lines instead of all that was read.

You don't have to do anything: pi uses subagents when they fit, for wide searches and for work that has independent parts. You can also ask for
it: "use three subagents to look through the logs of these services".

- **In the conversation** a subagent has one or two lines: what it's doing now, its model and level of thinking, its steps, time and tokens, and with
  one of HIC's models how many tokens a second it writes, on average: while it writes, and once it's finished, but not while a command runs. `ctrl+o` opens its last steps and its whole answer.
- **`/ps`** lists the subagents beside the commands in the background. Enter shows what one did, `x` twice stops it, `m` writes to it. While some work, the status line
  has `2 running`.
- **On HIC's Code page,** with remote control: the same, live ([remote-sessions.md](remote-sessions.md)).
- **3 work at once,** the rest wait for their turn, in order. [You can change that number](#at-once). Up to 20 can work or wait.
- **In the background,** if pi wants to go on meanwhile: it's told when a subagent is done, as with a command.
- **Writing a message** while pi waits for a subagent lets go of it, so pi reads your message at once. The subagent goes on in the background.
- **Esc** stops the subagent that pi waits for. Those in the background go on; stop them in `/ps`, or tell pi.
- **Asking more:** pi can ask the last 20 subagents again. They still know what they did, also one that was stopped. Runs of [jobs](scheduled-jobs.md) and looks of [monitors](background-commands.md) are subagents too, but don't count here: only their last 5 stay in the list.
- **Correcting one that is at work:** tell pi, or write to the subagent yourself, with `m` in `/ps` or on the Code page. It reads your message after the
  step it's at and goes on; nothing begins again. pi is told what you wrote, together with the answer. From 1.17.0.
- **[Staying ready, asking one yourself, and interrupting](#ready),** from 1.25.0.
- **[They write to each other and to pi](#messages)** while they work, from 1.28.0.
- **If HIC or the model is offline,** they wait where they are and go on by themselves, from 1.29.0 ([more](remote-sessions.md#when-hic-is-away)).
- **`/reload`** stops subagents that work. pi is told, and can let each go on where it was.
- **When pi closes,** also with `/new` and `/resume`, all are stopped and what they knew is gone. Open the session again and it says which ones.
- **What they use** is in pi's totals (`/session`, and the line at the bottom).

<a id="ready"></a>
## Ready for messages

From 1.25.0. "Have a subagent learn how the billing works, and keep it ready for my questions." After its answer such a subagent stands as **Ready for messages** in `/ps`, in the conversation and on the Code page, in front of those that are finished.

- **You can write to it,** with `m` in `/ps` or in the box on the Code page. It still knows all it did. What it answers you stays there: pi only gets a short note, the next time it works, that you wrote and what.
- **pi can write to it too.** That answer goes to pi, as always.
- **It costs nothing while it waits:** no place among those at work, nothing on the server, only memory in pi. At most 8 can be ready. They stay over `/reload`, and are gone when pi closes.
- **To end it,** `x` twice in `/ps`, End on the Code page, or tell pi. Its work was done, so nothing is lost by that; it's then one of the finished.
- **The finished ones** can be written to in the same way, as long as pi still remembers them. The difference is that newer ones push them out.

**Interrupting.** A message waits until the step is over, which can take long: a build, a download, a command that hangs. "Interrupt" at the message on the Code page, or `i` in `/ps`, ends that step, and the message is read at once. A running command is
killed with all it started, and half an answer is dropped. The subagent keeps all it knows. It's told that its step was cut off, so it looks at what was already done before it does it again. pi can do this too, but only where the step is wrong or pointless by now.

**After one minute** without being read, pi is told of the message, whoever wrote it: which subagent, what it's doing and since when, the last line that its command printed, and what waits there. pi then looks and decides whether to leave it, interrupt it or stop it. It's told once for each message, and nothing is interrupted by itself, as a long build may be just
what it should do. If pi is waiting for a subagent at that moment, it's let go of it first. The same holds for a subagent of a [workflow](workflows.md), and for one that waits for its turn.

**Who wrote it.** Each message a subagent gets begins with a line of ours that says whether it's from you, from pi's main agent or from another subagent, and it's told that your word counts most, then the main agent's. Text that only looks like such a line is marked, so it can't pass for one. The page and `/ps` show who wrote a message, and not the line.

<a id="messages"></a>
## Messages between agents

From 1.28.0. Before that a subagent could only say something with its last answer. Now it can tell pi in the middle of its work that the build is broken, ask which of two ways is meant, or tell another subagent what it found. You don't have to do anything for it. You see it as steps: "Asked a2: Which port?", with "waiting for a reply" until there is one.

- **Nobody has to wait.** Whoever writes a message goes on. The other one reads it after the step it's at, as it reads one of yours.
- **Some messages need a reply.** Mostly they don't, and then they say nothing of it. The one who was asked replies, or closes the question: "answered already" or "not needed". The one who asked is told which.
- **Waiting costs nothing.** A subagent that can't go on without a reply ends its turn and stands as "Waiting for a reply from a2". It uses no place among those at work, so others go on. The reply wakes it, and only what it says at its real end is its answer. If pi's main agent waits for a subagent in that moment and is asked something, it's let go, so that it can reply.
- **Nobody waits for ever.** Who is about to end its turn with a reply still owed is reminded, once for each question. If it ends all the same, fails or is stopped, the one who asked is told that no reply comes. If some wait for each other, all of them are told, and if that doesn't help, their questions are closed.
- **No endless talks.** At most 6 messages between two of them without any other work in between, 5 open questions for each, 40 messages for one task of a subagent, 4000 characters in one. Whoever reaches a limit is told what to do instead.
- **Interrupting.** A subagent may cut off another one's step, only if that is wrong or pointless by now. It's told the price first: the running command is killed, half an answer is lost, and work may have to be done again. pi's main agent can't be interrupted by a subagent, only by you.
- **What such a message may do.** Nothing more than before. No agent can pass for you: the main agent gets what a subagent wrote as a quotation, and it's said that it isn't from you. Another subagent can ask and tell, but not change a task or allow anything. A subagent can't give new work to one that has finished; only you and pi's main agent can.

Subagents of a [workflow](workflows.md) can do the same. Runs of scheduled jobs and looks of monitors can't: nobody writes to those. `/reload` and closing pi end all open questions, and pi is told which of its own got no reply. If another package has a tool named `message`, that one stays and ours isn't there.

<a id="at-once"></a>
## How many work at once

3, unless you change it. In pi:

```
/hic subagents 6
```

- **From 1 to 8.** `/hic subagents` without a number lets you choose from a list, and `/hic` shows which one it is now.
- **It counts right away** and for all sessions on this computer, those that are open too. Subagents that wait begin at once; with a smaller number nobody is
  stopped, fewer begin.
- **It stays** when pi closes and when the package is updated. It's in `~/.pi/agent/hic/state.json`, where you can also write it by hand:
  `"helpers": { "at_once": 6 }`. Without it, it's 3.
- **For one [workflow](workflows.md) only,** say it in your message ("at least 6 in parallel"). Your setting stays as it is.

More at once isn't faster by itself: they share the graphics cards, so each one writes more slowly, and with more requests than the server has slots they
take turns. It helps most when subagents spend their time on commands and searches, or use another provider's model. 8 is the most because one API key can have 10
requests at the same time, and pi needs one for itself. Two pi sessions with 8 subagents each can go over that; the server then refuses some, and pi tries again.

## Fresh, or a branch of the conversation

pi chooses for each subagent (from 1.21.0), also in a [workflow](workflows.md), and you can ask for either:

- **Fresh:** it knows nothing but its task. pi can give it a system prompt of its own, which says who it is: a strict judge, a new user, a character in a story. It takes the place of pi's prompt; your `AGENTS.md` still holds.
- **A branch:** it begins with the whole conversation up to now, all that was read and said, and goes on from there with one task. "Branch off two subagents that each try one of these ways."

A branch needs no long explanation and starts quickly, as the server still knows the beginning. But it carries the whole conversation, and needs a slot that is as large. Of the large ones there are
only a few: several branches of a long conversation mostly take turns, which makes all of them slower. Fresh subagents are small and really work side by side, and they look at things without what the conversation already believes.

A branch has the same tools as the main session, in name: those that a subagent may not use refuse. Its context may grow by 100,000 tokens (190,000 in all, if that is more) before it's summarized.

Each run of a [scheduled job](scheduled-jobs.md) is a subagent too.

## What a subagent can do

A subagent has the tools that the main session has at that moment, those of your other packages too, and calls each of them through the main session.

- **What is blocked for pi is blocked for its subagents.** A package with permission rules sees each call of a subagent as it sees pi's own, before it
  runs, and can refuse it or ask you. The question comes up in pi as always, also for a subagent in the background.
- It can't start subagents, commands in the background or monitors, change pi's to-do list, publish artifacts, or ask you something.
- Its commands are ended after 10 minutes, unless it gives them another time.
- It follows the same `AGENTS.md` files and has the same skills as the main session, except those of this package.
- It uses the main session's model and level of thinking, unless its file or your request says otherwise. Its context is 190,000 tokens at
  most; before that it's summarized.
- Other packages only see its tool calls. One that changes prompts or reads along with the conversation doesn't reach a subagent.

Two subagents that change the same files would get into each other's way. pi is told not to do that, but nothing prevents it.

## Kinds of subagents

pi chooses one of these when it fits, or when you name it ("let a reviewer look at this change"):

| Kind | For | Its tools |
|---|---|---|
| `scout` | Finding where something is and how it hangs together. Thinks little, so it's quick | `read`, `grep`, `find`, `ls` |
| `reviewer` | Looking for real mistakes in a change, a plan or code | the same and `bash` |
| `second-opinion` | Thinking a decision or a hard problem through again, and saying what speaks against it | the same, `bash`, and the web if pi has it |

They're told to change nothing. `scout` also has no tool for it; the other two have `bash`, for `git diff` and tests, so for them it's only an
instruction. A file of yours with the same name is used instead.

### Your own

A Markdown file in `~/.pi/agent/agents/` makes a kind that pi can choose by its name. Files written for other packages mostly work as they are.

```markdown
---
name: scout
description: Finds where something is in a large code base
tools: read, grep, find, ls
model: chat.example.com/some-model
thinking: low
---
You look for things in code. Answer with file paths and line numbers, and no more than ten lines.
```

- Only `name`, `description`, `tools`, `model` and `thinking` are read. Without `tools` it has all that a subagent can have. A tool that the main
  session doesn't have isn't there for a subagent either, whatever the file says.
- `grep`, `find` and `ls` run as commands in the main session's `bash`, unless they're turned on in pi. So rules for commands hold for them.
- If the model isn't in this pi, the main session's is used.
- pi is told of new files at the next start or `/reload`.
- **Files in a project** (`.pi/agents/`) come from whoever wrote the project. When pi wants to use one, you're asked once for this folder, and again when one of
  the files has changed. They need a project that pi trusts, and aren't used where nobody can be asked.

## What is kept, and where

- **What a subagent read and wrote,** messages too, is only in pi's memory: about half a megabyte for each. It's gone when pi closes, or when 20 newer ones are over. No file is written for it.
- **In pi's session file,** as with any tool: the task, the answer (cut at 16,000 characters), the messages that pi's main agent wrote or got, and what was used. For a subagent that pi waited
  for, pi itself also notes which tools it called, and with what. The file goes away with the session.
- **HIC** passes on what a subagent is doing only while somebody looks, with passwords and keys hidden, and saves nothing of it. The steps in the
  conversation are handled as all others.
- **`~/.pi/agent/hic/state.json`** has the project folders whose kinds you agreed to, as a path and a hash, and how many subagents work at once if you changed it.
- When a command writes a lot, pi's `bash` puts all of it into a file in the system's temporary folder, as it does for pi itself.

## Good to know

- `pi -p` and JSON mode have no subagents of ours.
- If another package has a tool named `agent`, that one stays and ours isn't there; pi says so once. Packages whose tool has another name, such as
  pi-subagents, work beside it. When both want to wake pi at the same moment, only one does.
- To turn subagents off: `"helpers": false` in `~/.pi/agent/hic/state.json`, then `/reload`.

What the model knows of it is in the tool's description (`remote/pi/hic-subagents/src/tell.ts`) and in the skill `remote/pi/hic-subagents/skills/subagents/`: when a subagent is worth it, when a
workflow is, and how to write a task. pi is told to read it before it uses one of the two tools for the first time.
