# Set up pi and opencode with HIC
Connect or install HIC in pi or opencode, update, change the API key, uninstall, where files are, web search.

This is for a computer with pi or opencode. How to install the HIC server itself is in the README of HIC's repository.

`YOUR-SERVER` stands for the address of this HIC. The exact command is in HIC: Settings, API keys, "Set up a coding agent".

## Connect

1. Install pi (pi.dev) or opencode (opencode.ai). HIC doesn't install them. For pi, its own installer: `curl -fsSL https://pi.dev/install.sh | sh` on macOS and Linux, `powershell -c "irm https://pi.dev/install.ps1 | iex"` on Windows. Settings > API keys > "Install pi" has them too.
2. In HIC: Settings, API keys, **Create key**. Copy it: it is shown only once.
3. Run the command on the computer:
   - macOS, Linux: `curl -fsSL https://YOUR-SERVER/connect.sh | bash`
   - Windows (PowerShell): `irm https://YOUR-SERVER/connect.ps1 | iex`
4. Answer its questions: the key, which agents, which model to begin with. The user has to do this in a terminal, pi can't. For pi also:
   - **Follow pi from HIC?** adds the package `hic-core`: the Code page and `/hic`. Then it asks for the extras, all chosen at first: background commands, subagents (with workflows), scheduled jobs (they need subagents), to-do list, artifacts, notifications.
   - **Let pi search the web?** adds `pi-web-access`. It isn't made by HIC and searches with Exa. It is only offered if pi is installed already.
5. Start `pi` or `opencode`. If it begins with another model, choose one of HIC's: `/model` in pi, `/models` in opencode.

Another program than these two: see `api/using-the-api.md`.

## Update

Run the same command again and choose **Update**. It keeps the key and the answers, and brings new models and the newest package with the extras that are there. Before version 1.22.0 all was one package; an update from there brings all extras. If the package isn't there, it asks "Follow pi from HIC?" again: choose Yes to get it. Then type `/reload` in each open pi, or restart it. Nothing updates by itself.

Do this when the Code page says that the package is too old, when a new model is missing, or when a tool described here isn't there. **Change** asks all questions again.

## Add or remove an extra

Run the setup command again and choose **Change**: it shows the list, where Space switches one on or off. An update alone never adds a new extra, it only says that there is one. Then `/reload`. `pi remove` with the folder of one takes it out too, such as `pi remove ~/.pi/agent/hic-todos`.

## Change the API key

- macOS, Linux: `curl -fsSL https://YOUR-SERVER/connect.sh | NEW_KEY=1 bash`
- Windows: `$env:NEW_KEY=1; irm https://YOUR-SERVER/connect.ps1 | iex`

The script also asks for a new key by itself if HIC no longer accepts the old one.

## Remove (uninstall)

- **Only from pi:** type `/hic remove` in pi. It can also remove just the packages ("Remove only the packages, keep the models"). It works without the server too.
- **From pi and opencode:** run the setup command again and choose **Remove HIC**, or directly:
  - macOS, Linux: `curl -fsSL https://YOUR-SERVER/connect.sh | REMOVE=1 bash`
  - Windows: `$env:REMOVE=1; irm https://YOUR-SERVER/connect.ps1 | iex`
- **If the user asks pi to do it:** pi follows the skill `hic`, which removes it from pi only.

Afterwards delete the key in HIC: Settings, API keys. Until then it still works. pi's sessions stay. So does pi-web-access: the removal shows the command for it, which begins with `pi remove`.

## Where things are on the computer

| What | Where |
|---|---|
| pi's API keys. Never show this file | `~/.pi/agent/auth.json` |
| HIC's models in pi, kept up to date by `hic-core` | `~/.pi/agent/models.json` |
| Default model, packages | `~/.pi/agent/settings.json` |
| The package `hic-core` | `~/.pi/agent/hic-core/` |
| Its extras | `~/.pi/agent/hic-background-tasks/`, `hic-subagents/`, `hic-cron/`, `hic-todos/`, `hic-artifacts/`, `hic-notify/` |
| Switches for all of them | `~/.pi/agent/hic/state.json` |
| Settings of pi-web-access | `~/.pi/agent/web-search.json` |
| opencode's settings | `~/.config/opencode/opencode.json` or `.jsonc` |
| opencode's key. Never show this file | `~/.local/share/opencode/YOUR-SERVER.key` |

- On Windows, `~` is the user's folder. `PI_CODING_AGENT_DIR` changes pi's folder.
- The script leaves a copy beside each file it changes, such as `models.json.backup-DATE-TIME`.
- Settings files with comments in them aren't changed. The script then shows what to add by hand.

## Which version

- The package's version is in `~/.pi/agent/hic-core/package.json`. **Update** says if there was a newer one.
- The setup works with opencode 1 and 2. It needs bash and curl, or on Windows PowerShell 5.1 or newer.

## When it doesn't work

| Message | Do |
|---|---|
| "HIC isn't set up in this pi", "There is no API key for ...", "The key in pi is for another address than ..." | Run the setup command, then `/reload` |
| "HIC doesn't take this API key any more" | Create a key, run the setup command, paste the key, then `/reload` |
| "This package is too old for HIC" | Update, then `/reload` |

More about faults: `problems/pi.md`.
