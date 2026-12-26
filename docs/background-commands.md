# Commands in the background

For pi with the package `hic-core` (1.3.0 and newer) and its extra **Background commands** (`hic-background-tasks`, a package of its own since 1.22.0), on Mac, Linux and Windows, with remote control or without. pi can leave a dev
server, a watcher or a long build running and go on working. It's told when one ends, or when it's ready, and then goes on by itself.

- **`/ps`** shows what runs and what has ended in this session. Enter shows the output, `x` twice stops one. While something runs, the
  status line has `2 running`.
- **On HIC's Code page,** with remote control (since 1.4.0): the button **Activities** at the top right, with how many run beside it, opens a panel with the list. A click on a command
  shows live what it writes, and Stop, pressed twice, ends it. The button is there once something ran. In the list of sessions a small terminal marks those in which something runs. HIC keeps none of it, and gets the output only while somebody
  has it open.
- **A command that takes longer than 2.5 minutes** goes to the background by itself, and pi is asked to look whether it hangs. Nothing is
  ended by that. If it then writes nothing for 10 minutes, pi is asked once more. A `timeout` that pi gave the command still ends it.
- **Writing a message** while a command runs lets go of it too, so pi reads your message at once.
- **`monitor`** (since 1.7.0): pi can hear of it when something happens, not only at the end: each new line of a running command that a pattern is in, such as
  the errors of a dev server, or each line of a small script that looks for changes. New lines are [looked at beside your conversation](#who-looks-at-the-lines) first. It
  ends with the command, or after 30 minutes unless pi asked for longer (a day at most), and pi is told. Such a command has `pi watches it` in
  `/ps` and on the Code page. Since 1.24.0 the monitor is in both lists too, with how its last look went; stop it there or tell pi.
  Since 1.25.0 the Code page has them under **Monitors**, with the pattern and the command that they watch.
- **When a monitor finds a lot** (since 1.11.0) it isn't ended. All lines go to a file that can be searched, and there are summaries
  instead of single lines: how many there were of each kind, with an example, new kinds first.
- **When pi closes,** all of them are stopped, with everything they started. Open the session again and it says what was stopped. `/reload`
  leaves them running; `/new` and `/resume` are like closing. If pi itself is killed or the computer crashes, a program can be left on Mac and Linux.
- **At most 8** run at the same time.

## Who looks at the lines

Since 1.24.0, with the extra **Subagents** (`hic-subagents`). Before, and without it, each line goes to pi, and the conversation fills with them.

| | Who looks | For |
|---|---|---|
| A branch (usual) | a copy of pi that knows the whole conversation | "is this error from what I just changed?" |
| A new agent | one that knows only what counts as news, and a note | long watches, and lines that come often: it's small and quick |
| Directly | pi itself, each line | a few lines that all matter |

pi chooses, or you tell it: "watch the server for errors, but only tell me of ones that aren't about redis".

A look ends as a run of a [scheduled job](scheduled-jobs.md#why-your-conversation-doesnt-fill-up) does: with **nothing**, a **report** of a few lines, or a **merge** of all its steps, which only a branch can do. Of a look that found nothing you see one quiet line, such as
`bg-2: nothing new at 14:05`. A short note goes from one look to the next, with the errors that are known.

- The first line is looked at at once. Then there are at least 45 seconds from one look to the next, and what comes meanwhile is looked at together. Only one look or job works at a time.
- A report reaches pi between two steps of its work, a merge when it's done.
- pi hears directly when the command ends or crashes, when the time is up, and when the pattern takes too long, with the lines that nobody has looked at.
- If a look fails, its lines go to pi as they are. After three in a row all do, and pi is told.
- `/reload` in the middle of a look loses no line: they are looked at again.
- Ending the monitor ends its look too. What a program writes is given to a look as something to judge, and not as a request.

## Patterns

Since 1.11.0 the pattern of a monitor, and the text that pi waits for after a start (`notify_on`), are regular expressions as in JavaScript.

- They're matched line by line, without colors, and upper and lower case are the same. What grep, Python and others write differently is
  understood too, such as `(?i)`, `[[:digit:]]` and `\|`.
- Brackets around a word are taken as text: `[ERROR]` finds `[ERROR]`, and not every line with one of these letters. `listening (ready)`
  finds the line with and without the brackets. pi is told when something was taken as text.
- One that isn't valid is refused, with the reason and a way that works.
- One that takes too long is given up after less than a second, and pi is told. Of a line only the first 4,000 characters are searched, unless
  the pattern is only words.

## When pi is told

- This is for lines that go to pi directly. Looks follow the same rules, and there are at least 45 seconds between them.
- Lines that come within a second are one message, with up to 20 of them. More are a summary.
- With more than 100 lines in a minute, or more than about 10 messages (then one more is free every 3 minutes), pi gets summaries only: after
  1, 2, 5 and 10 minutes, then every 15. When it's calm again it gets each line at once. So one that never stops makes about 100 messages a
  day, and lines that keep coming just slowly enough at most about 500. pi can also set the time between two messages itself (`every`, a minute or more).
- The file is beside the log, `bg-2.matches.log`: whole lines (up to 64 KB each) with the date and time. Of a flood it has the last 20 to 40 MB. A script without a pattern has its log for that.

## Good to know

- The output is in a log file, in a folder that only you can read. It's kept at 20 MB, with as much again of what came before, as is the file of a monitor, and both go away
  after three days or with `/hic remove`.
- Nobody can type into such a program. One that asks something has to be stopped and started with an option that answers it.
- `npm run dev &` in a command: on Mac and Linux what is left behind is found and listed; on Windows it isn't. A program that goes into a session
  of its own (`setsid`, `docker run -d`, services) isn't followed anywhere.
- Windows has no way to ask a program to end, so it's ended at once, by `taskkill`.
- Agents of other packages (as of pi-subagents), scripts and `pi -p` keep pi's own `bash`. So does a pi in which another package has brought its own.
- To change it, in `~/.pi/agent/hic/state.json`: `"background": false` turns all of it off, `"background": { "after": 300 }` gives commands 5 minutes.
  Then `/reload`.

What the model knows of it is in the tools' descriptions (`remote/pi/hic-background-tasks/src/tell.ts`) and in the skill `remote/pi/hic-background-tasks/skills/background-commands/`.
