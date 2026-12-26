# pi: scheduled jobs (cron)
Scheduled jobs (cron) in pi: check something at set times or every few minutes, how a run ends, job_decide errors, jobs that fail.

pi has them with the extra "Scheduled jobs" (`hic-cron`), which needs "Helpers" (`hic-agents`). From 1.23.0. The web chat doesn't have them.

## What a job is

A prompt that runs at set times beside the conversation. Each run ends in one of three ways: **nothing** (the conversation gets nothing), a **report** (a few lines, and pi goes on), or a **merge** (all steps of the run come into the conversation). So checks that find nothing don't fill the context.

## How to ask for one

In plain words: "Every weekday at 8:30, look whether the nightly build passed", "Look at pull request 42 every 10 minutes, for 3 hours at most".

| | Can be |
|---|---|
| When | times of the day; times on certain days of the week; or every so many seconds, minutes or hours, at least 45 seconds |
| How often | 1 time to without an end |
| Where | a branch, which knows the whole conversation; or a new agent, which knows only its prompt and the note |
| Note | a few lines that one run leaves for the next: what was seen last |
| Script | a command that looks first. If it writes nothing, the model isn't asked |

Times are those of the user's computer.

## Seeing and stopping

`/ps` in pi, or the panel of the Code page: next run, how the last one ended. `x` twice in `/ps` removes one. Or the user tells pi to stop it.

## When something is wrong

| What happens | Why | What to do |
|---|---|---|
| A job didn't run | pi was closed or in another session, or the computer slept. Missed runs aren't made up for | Leave pi open with that session |
| It's gone | `/new` ends jobs. They come back only when the same session is opened again | Create it again |
| A run was left out | the last one still worked | A longer interval, or a smaller task |
| `job_decide` gives an error about `job_context` | A run must look at the context right before it decides, with nothing else in between | Call `job_context`, then `job_decide` again |
| `job_decide` refuses a merge | it doesn't fit into the conversation, or the run is a new agent and no branch | End with `report` |
| It tells the same thing again and again | the note doesn't say what was seen | Tell pi to keep in the note what it saw last |
| It makes everything slow | a branch of a long conversation needs one of the few large slots | `fresh` instead of a branch, a longer interval, or a script first |
| pi has no such tool | the extra isn't installed | Setup command, "Change", "Scheduled jobs" (`pi/setup.md`), then `/reload` |

A job is not the way to wait for a command (`run_in_background` tells by itself) or for a line in a log (`monitor`).
