# Commands in the background

For pi with the package `hic` (1.3.0 and newer), on Mac, Linux and Windows, whether a session is shared with HIC or not. pi can leave a dev
server, a watcher or a long build running and go on working. It's told when one ends, or when it's ready, and then goes on by itself.

- **`/ps`** shows what runs and what has ended in this session. Enter shows the output, `x` twice stops one. While something runs, the
  status line has `2 running`.
- **On HIC's Code page,** in a shared session (since 1.4.0): the button at the top right, with how many run beside it, opens a panel with the list. A click on a command
  shows live what it writes, and Stop, pressed twice, ends it. The button is there once something ran. In the list of sessions a small terminal marks those in which something runs. HIC keeps none of it, and gets the output only while somebody
  has it open.
- **A command that takes longer than 2.5 minutes** goes to the background by itself, and pi is asked to look whether it hangs. Nothing is
  ended by that. If it then writes nothing for 10 minutes, pi is asked once more. A `timeout` that pi gave the command still ends it.
- **Writing a message** while a command runs lets go of it too, so pi reads your message at once.
- **`monitor`** (since 1.7.0): pi can be told each time something happens, not only at the end: each new line of a running command with a text in it, such as
  the errors of a dev server, or each line of a small script that looks for changes. A message wakes pi, so this uses the model each time. It
  ends with the command, after 30 minutes unless pi asked for longer (a day at most), or when it sends too much (more than 200 lines in a
  minute, or 30 messages in 10), and pi is told. Such a command has `pi watches it` in `/ps` and on the Code page; to end it, stop it there or tell pi.
- **When pi closes,** all of them are stopped, with everything they started. Open the session again and it says what was stopped. `/reload`
  leaves them running; `/new` and `/resume` are like closing. If pi itself is killed or the computer crashes, a program can be left on Mac and Linux.
- **At most 8** run at the same time.

## Good to know

- The output is in a log file, in a folder that only you can read. It's kept at 20 MB, with as much again of what came before, and goes away
  after three days or with `/hic remove`.
- Nobody can type into such a program. One that asks something has to be stopped and started with an option that answers it.
- `npm run dev &` in a command: on Mac and Linux what is left behind is found and listed; on Windows it isn't. A program that goes into a session
  of its own (`setsid`, `docker run -d`, services) isn't followed anywhere.
- Windows has no way to ask a program to end, so it's ended at once, by `taskkill`.
- Helper agents (as of pi-subagents), scripts and `pi -p` keep pi's own `bash`. So does a pi in which another package has brought its own.
- To change it, in `~/.pi/agent/hic/state.json`: `"background": false` turns all of it off, `"background": { "after": 300 }` gives commands 5 minutes.
  Then `/reload`.

What the model knows of it is in the tools' descriptions (`remote/pi/src/tell.ts`) and in the skill `remote/pi/skills/background-commands/`.
