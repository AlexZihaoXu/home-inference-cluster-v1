# Workflows

For pi with the package `hic-core` and its extra **Subagents** (`hic-subagents`), with remote control or without. A workflow is a short script that pi writes itself. It gives work to
several [subagents](subagents.md) in steps and makes one result of their answers: "review these four files, then have each finding checked by
someone else, and give me only the confirmed ones".

Ask for it in your own words ("use a workflow to …"), or pi decides for it when work has several parts or steps. For a single piece of work it
takes a subagent alone.

- **It runs in the background.** pi goes on or waits for you, and is told when there is a result.
- **3 subagents work at once,** those of `agent` included; the rest wait. **You can change that number:** `/hic subagents 6` in pi, from 1 to 8, for all from now on
  ([more about it](subagents.md#at-once)). For one workflow only, ask for it ("at least 6 in parallel"). A workflow can have 200 in all.
- **One workflow at a time.** pi is told so if it wants to start a second one.
- **If a subagent fails,** the others go on. pi gets the result with a gap and is told which one failed and why.
- **If HIC or the model is offline,** nothing fails: the workflow waits where it is and goes on by itself, from 1.29.0 ([more](remote-sessions.md#when-hic-is-away)). Keep pi open.

## Seeing what it does

A workflow is drawn as a tree: phases, in them groups that run together (`parallel`) or step by step (`pipeline`), and in those the subagents.

```
● Works: 42 s (w1) (/ps)
├ ✓ Find: 4 subagents
└ ● Check: 2 done, 3 running, 5 waiting
  └ ● pipeline, 4 items, 2 steps
    ├ ● src/cart.ts: 1 done, 2 running
    │ └ ● Is the total right?, NemoChonk Nano (high): thinking (2 steps, 13 s, 62 tok/s)
    ...
```

Each subagent has its model and level of thinking behind its name, also while it waits, and with one of HIC's models how many tokens a second it
writes: on average, without the time before an answer begins.

- **In the conversation,** its step shows this live: what works now, and one line for what is over. `ctrl+o` opens the script and the whole tree.
- **`/ps`,** then Enter on the workflow: the whole tree. Up and down go from subagent to subagent, Enter shows what one is doing or did, Escape goes back.
  `x` twice stops what is marked: one subagent, and the workflow goes on without its answer, or in the first line all of it.
- **On HIC's Code page,** with remote control: the same.
- If pi runs in regular mode (`--tui-mode regular`), the live tree is above the editor instead of in the conversation.

What each subagent did can be opened until pi closes, for the newest ones, 40 MB in all. After pi was closed the tree is still there, without the
subagents' steps.

Where a subagent is drawn is only what is certain. When a script waits for something and then asks for a subagent in the middle of a step, nobody can
know which step that was: the subagent is then drawn directly in its phase.

## Stopping

- In `/ps`, on the Code page, or by telling pi: the script and all its subagents end.
- `/reload`, `/new`, `/resume` and closing pi stop it too, and its answers are gone. pi is told, and can run it again.
- What subagents have changed in files stays.

## What a script can do

It's JavaScript, and runs in the sandbox that pi has for its own scripts (`codemode`): separate from pi, with memory of its own. It can only

- `agent(prompt, { label, schema, agent, model, system, fork })`: give work to a subagent. With `system` it has a system prompt of its own, for roles; with `fork: true` it's
  [a branch](subagents.md#fresh-or-a-branch-of-the-conversation) that knows the conversation as it was when the workflow began. With `schema` the answer is an object of that form; a subagent that
  doesn't give one is asked again, up to three times in all.
- `parallel([...])` and `pipeline(items, step, ...)`: run several, together or each item step by step.
- `phase(title)` and `log(text)`: tell you where it is.

It has no files, no commands, no network and none of pi's other tools. All of that is only in its subagents, and for them
[the same rules](subagents.md#what-a-subagent-can-do) hold as for any subagent: what is blocked for pi is blocked for them, and what pi has to ask you
about, they have to ask too.

Limits, so that a script with a mistake can't run forever:

- 30 seconds of computing without waiting for a subagent, then it's ended.
- 200 subagents, 1000 lines of `log`, 64,000 characters from one subagent's answer.
- pi reads the first 16,000 characters of the result; if there's more, it's told in which file the rest is. The file is in the system's temporary
  folder and is deleted after a few days.

**One thing can't be stopped.** When pi runs under Bun, which its standalone program does, a single very long calculation can't be interrupted, such as a
search in a text of many millions of characters. pi doesn't wait for it: the workflow is over, its subagents have ended, and you're told. But the
calculation uses one processor core until it's finished or you close pi, and until then there can't be another workflow. pi's own scripts aren't
affected.

## Good to know

- Workflows need subagents, and a pi in which the sandbox works as expected. That's tried once for each version of pi, which takes a moment. If it
  doesn't work, there is no `workflow`, one line says so, and everything else goes on as before.
- If another package has a tool named `workflow`, that one stays and ours isn't there.
- `pi -p` and JSON mode have no workflows.
- To turn them off: `"workflows": false` in `~/.pi/agent/hic/state.json`, then `/reload`.
- pi's session file has the script, the result as pi reads it, and a small copy of the tree: titles and errors, passwords and keys hidden.

What the model knows of it is in the tool's description (`remote/pi/hic-subagents/src/tell.ts`) and in the skill `remote/pi/hic-subagents/skills/subagents/`, which it's told to read first. After an update of pi, `remote/pi/test/sandbox.test.ts` tries the sandbox
for real: `PI_PACKAGE=<folder of pi-coding-agent> bun test test/sandbox.test.ts`.
