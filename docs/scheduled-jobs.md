# Scheduled jobs

For pi with the package `hic-core` (1.23.0 and newer) and its extras **Scheduled jobs** (`hic-cron`) and **Subagents** (`hic-subagents`), whether a session is shared with HIC or not. pi can check something at set times or every few minutes, and only comes back to
your conversation when there is something to do.

Ask for it in your own words:

- "Every morning at 8:30, look whether the nightly build passed."
- "Look at pull request 42 every 10 minutes until it's merged, at most for 3 hours."
- "On Mondays and Thursdays at 9, check for new versions of what we use."

pi says what it set up, when the next run is, and when it ends.

## Why your conversation doesn't fill up

A job doesn't run in the conversation. Each run is a [subagent](subagents.md) of its own beside it: a **branch** that knows all that was said so far, or a **new agent** that knows only its task and a note. It does the check, and then has to choose:

| It ends with | When | What comes into your conversation |
|---|---|---|
| Nothing | All is as before | Nothing. You see one quiet line |
| A report | The result matters | A few lines, and pi goes on from there |
| A merge | pi needs all that the run read or did (only from a branch) | All of its steps, and pi goes on from there |

Before it chooses, it has to look at how large its steps are and how much room your conversation has left. Without that look the choice is refused, and it's told what to do. A merge that doesn't fit is refused, and becomes a report. At most 60,000 tokens can be merged, and 10,000 have to stay free. A run that ends without choosing is
reminded once; then its last answer is the report.

pi gets a result only when it isn't at work, and a message from you always goes first. [Monitors](background-commands.md) look at what they find in the same way since 1.24.0, and of both only one run works at a time.

## When

- At times of the day, every day or on certain days of the week.
- Every so many seconds, minutes or hours, from 45 seconds to 7 days.
- From once to without an end. pi always has to say how often.

The times are those of your computer. A run that is due while the last one still works is left out and doesn't count.

**Jobs only run while pi is open with that session.** After `/reload`, or when you open the session again, they're back; what was missed isn't made up for. When the computer slept, a job that runs every so often
runs once as soon as it's back. `/new` ends them. A run that `/reload` interrupts begins again.

## See and stop them

- **`/ps`** in pi lists the jobs with their next run and how the last one ended. `x` twice removes one, with the run that is at work.
- **On HIC's Code page,** in a shared session, they're under **Activities**, with commands and subagents. HIC keeps none of it.
- Or tell pi: "stop the job for pull request 42".

## The note

A run remembers nothing of the one before. So each job has a short note that a run leaves for the next one, such as "last seen: build 412, passed". That's how it knows what is new.

## When runs fail

The list shows it. pi is told after three in a row, once, or when a job ends with a failure. A failed run counts.

## What it costs

Each run uses the model, except when a small script looks first and finds nothing. A branch carries the whole conversation and needs a place on the server as large as it, of which there are few. So pi is told to take a new agent or a script for checks
every few minutes, and to check as seldom as is useful.

A run may do what pi may do, no more: rules of other packages about what is allowed hold for it too.

## Limits

20 jobs in a session. A run may take 20 minutes, with waiting for its turn, and a script 60 seconds. A prompt has at most 6,000 characters, a note 1,000 and a report 4,000. Of what a script writes, a run gets the last 8,000.

What the model knows of it is in the tools' descriptions (`remote/pi/hic-cron/src/tell.ts`) and in the skill `remote/pi/hic-cron/skills/scheduled-jobs/`.
