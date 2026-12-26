# pi: helpers and workflows
Helpers (subagents) in pi: when to use them, fresh or branch, workflows, how many at once, kinds, stopping.

## What they are

- A **helper** is another agent that pi starts for one task. Only its answer comes back, so the main conversation stays small.
- A **workflow** is a script that pi writes to run several helpers in steps, side by side or one after the other.
- The web chat doesn't have them.

## Fresh or branch

| | Knows | Good for | Price |
|---|---|---|---|
| **Fresh** (usual) | only its task | searches, independent parts, fresh eyes, roles | pi has to explain everything in the task |
| **Branch** (`fork: true`) | the whole conversation so far | work that depends on much of it | it is as long as the conversation from its start |

Branches of a long conversation only fit into large slots, of which a server usually has few. So several at once mostly take turns (time slicing), and each is slower. A branch starts quickly, as the server still knows the conversation, but it can't be one of the kinds below.

A fresh helper can get a system prompt of its own (`system`), which says who it is: a strict judge, a new user, a character. "Let three helpers with different roles discuss it."

Neither is good for quick fixes, two changes in the same files, or questions to the user (a helper can't ask them).

## How to ask for one

pi uses them by itself when it helps. The user can also say it: "Let a reviewer look at this change", "Use a workflow to check every file", "Branch off a helper that tries the other way".

## How many at once

- **3** at first, the rest wait. With more, each is slower. The user changes it with `/hic helpers 6` (1 to 8), right away for all pi sessions on this computer. `/hic` shows it.
- For one workflow only, tell pi: "6 in parallel" (at most 8).
- Up to 20 helpers can work or wait. A workflow can have up to 200 in all, and one workflow runs at a time.

## Kinds of helpers

| Kind | For | Thinking |
|---|---|---|
| `scout` | Finds where something is | low |
| `reviewer` | Looks for real mistakes in a change | high |
| `second-opinion` | Thinks a decision through | high |

These three are told to change nothing. A helper without a kind can change files. All follow the main session's `AGENTS.md` and permission rules, and use its model and thinking level unless something else is set.

**Own kinds:** a Markdown file in `~/.pi/agent/agents/`, then `/reload`:

```
---
name: tester
description: Runs the tests
tools: read, grep, bash
thinking: low
---
Run the tests. Report only what fails.
```

- `tools`, `model` and `thinking` can be left out. An own kind with the name of a ready one replaces it.
- A project that pi trusts can have kinds in `.pi/agents/`. pi asks the user once before it uses them, and again when a file changes.

## Seeing what they do

- In pi: `ctrl+o` opens the steps in the conversation. Or `/ps`, then Enter.
- On HIC's Code page, if the session is shared: "Helpers" at the top right.

## Writing to one

- Press `m` in `/ps`, use the box in the Code page's panel, or tell pi what to pass on. The helper reads it after its current step.
- The last 20 that have ended can be asked more, and still know their work: tell pi.

## Stopping

- `x` twice in `/ps`, Stop twice on the Code page, or tell pi. Esc stops a helper that pi is waiting for; those in the background go on.
- One helper of a workflow can be stopped alone. The workflow goes on without its answer.
- `/reload` stops both. pi can let single helpers go on afterwards, but a workflow has to run again. Closing pi, `/new` and `/resume` end both for good.
- Changes a helper made to files stay.

## What is kept

- pi's session file keeps the task, the answer and the usage, and of a workflow the script and the result. What helpers did step by step is gone when pi closes.
- HIC doesn't store their steps. Their tokens count for pi's API key.

## Limits

- A fresh helper's context: 190,000 tokens at most, then it is summarized.
- pi reads 16,000 characters of an answer or a workflow's result. The rest of a result is in a file.
- One command of a helper: 10 minutes, unless it sets another time.

Turning them off: `"helpers": false` or `"workflows": false` in `~/.pi/agent/hic/state.json`, then `/reload`.
