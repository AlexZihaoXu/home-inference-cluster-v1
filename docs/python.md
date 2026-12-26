# Python for the chat

The model can write Python for math, pictures and files such as Excel workbooks, and HIC runs it. The code can't reach a file of the server, the internet or another program: it runs in
WebAssembly, inside a container that has none of these either.

- **What it has:** Python 3.14 with numpy, pandas, sympy, matplotlib and Pillow, and for documents openpyxl, XlsxWriter,
  python-docx, python-pptx, pypdf, fpdf2 and lxml. Nothing can be installed while it runs.
- **What goes in:** the code, and the chat's files that the model names. Each is there at its path, as it is (`uploads/a.xlsx`), and as bytes in
  `files` (`files["uploads/a.csv"]`): of a document that is its text, and a spreadsheet gives each sheet on its own (`files["uploads/a.xlsx!Sheet1"]`,
  with tabs). At most 32 MB together.
- **What comes out:** what was printed, the last expression's value, the traceback of an error, and up to 4 pictures: matplotlib figures
  that are left open or saved, and Pillow images that are shown, saved or the last value. And files, see below.
- **Limits:** 15 s, about 350 MB for Python, output cut at 2,000 lines or 50 KB, pictures at most 1,600 pixels wide or high and 4 MB each.
- **Every run starts fresh.** `open("x", "w")` works, but writes into the run's own memory, and is gone with it. There is no disk behind it.
- **Turns:** two runs at the same time, one per person. Others wait, up to 90 s.

## In the chat

- The step says what goes on: "Writing Python", "Running Python", "Ran Python", or how it failed. Opened, it shows the code, what came out and
  how long it took.
- **Live:** while the model writes the code it grows in a small box under the step that follows its end, like a thought, and below it what the
  code prints as it prints it. A click makes both tall, to scroll in. The box folds when the reply goes on, unless it was made tall. Whoever
  reloads or opens the chat elsewhere meanwhile sees both so far.
- Pictures of a run that worked stand in the answer, and the model sees them too. They belong to the reply: a branch gets its own copy, and they
  go with the chat. Click one to see it large and to download it. Of a run that failed there are none.

### How it gets there live

The node streams a call's arguments, and pi-ai reads what is there of the unfinished JSON (`llm.ts`). The container has always sent each printed
line at once; `box.py` also sends a line that isn't complete when nothing was sent for 0.1 s. The client (`python/client.ts`) checks and cuts it like the result and
tells it at most ten times a second, never more than the 2,000 lines or 50 KB that the result has. The page gets both as `live` events with only what is new
(`live-texts.ts`: `{ id, part: "code" | "output", from, d }`, where `d` takes the place of everything after `from`).

These events are in memory only: they have no number, aren't stored or replayed, and are forgotten when the step is done. A page that
connects gets all so far as one such event. The result is made as before, from the whole answer, and not from what was shown live.

## Files that a run makes

What the code saves in `out/` becomes a file of the chat, with a card to open and download it. The folder is in the run's own memory like all others:
at the end the runner reads it and sends the bytes the way it sends pictures. Nothing on the server is ever touched by a name or path that the
code or a file chose.

- **What the server does with them** (`web/server/src/python/tool.ts`): it takes them for a stranger's. It counts again (10 files, 30 MB a run), finds out what each is from
  its bytes, and puts it on the disk under a random id, like an upload. The name is only a column in the database, and goes through the rules for the chat's paths:
  no `..`, no control characters, never into `uploads/`.
- **A text** of up to 2 MB is kept as a text of the chat, so that the model can edit it. Anything else is read by the converter for its preview
  (`web-documents.md`), and can only be downloaded, never opened as a page of HIC. PNG and JPEG are shown, if they aren't huge.
- **The same name again** makes the next version, and the older ones can be brought back. The user's own files in `uploads/` never change.
- A run that failed or was stopped gives none. Links in `out/`, devices and the like aren't followed and count as left out.
- They count for the person's 1 GB, and go with the chat.

**What it can't do:** formulas get their values only when Excel or LibreOffice opens the file. openpyxl loses shapes, some charts and what it doesn't know;
the model is told to look for them first. Office files can't be turned into PDF. 20,000 rows are about as much as fits into the 15 seconds.

## Links to download

`download_link` gives the model a link to one file of the chat, as it is at that moment (`web/server/src/downloads/`). It works for 24 hours and **only for the
owner of the chat, signed in**: the model reads what strangers wrote, so it can't make anything public. It ends with the file, the chat or the account.
Someone else who opens it reads the same as for a link that never was. For other people there is "Share", which only the user can press.

## How it's closed off

Pyodide (Python in WebAssembly) alone isn't a sandbox: code in it can get at JavaScript, as several products had to learn. So there are
three layers, and each is built as if the one before it were already broken.

1. **JavaScript is empty** (`web/python/box.ts`). Before the code comes in, the process gives up all of Deno's permissions, and everything but
   the bare language is removed: no Deno, no `fetch`, no `eval`, no way to make code from text. The modules that lead to JavaScript are gone
   from Python too, but that's only tidiness.
2. **The process can do nothing** (`web/python/box.sh`, `filter.ts`). The kernel refuses it sockets, new processes, signals, memory shared with others,
   and every file but the program's own, which it can only read (seccomp and Landlock). Its data can take 1.25 GiB at most (Python gets about 350 MB of
   that, as the rest is Deno's and Pyodide's own), it has no environment, and is
   killed at the end of its run, or at the limit. One process is kept ready, and none is used twice.
3. **The container reaches nobody** (the compose files). Its network has no way out and no address of the machine on it; only the web server is there
   too. Its disk is read-only and nothing is mounted. It has no rights and an account that nothing else uses, and limits for memory, processors and processes.

The web server takes the answer for text, pictures and files of a certain size and nothing more, and checks and cuts it again (`web/server/src/python/client.ts`).

## Running it

- `web.sh start dev` and `start prod` build and start it with the web server. The first build takes a few minutes and needs about 300 MB of disk.
- The web server uses it when `PYTHON_URL` is set, which the compose files do. Without it the model has no such tool. When the container is down,
  the model is told that Python isn't available, and the chat goes on.
- It takes about 520 MB of memory while nobody uses it, at most 2.5 GB, and two processors.
- `web.sh test-python` builds it, starts it closed as above, and tries to get out in every way we could think of (`web/python/test/`). Run it after every
  change of a version, and of anything in `web/python/`. It takes about ten minutes and doesn't touch dev or prod.

## New versions

Everything is pinned in `web/python/Dockerfile`: Deno and Debian by digest, Pyodide by hash. Most packages come from Pyodide's own release, each
checked against the hash in its lock file. Those that it doesn't have come from PyPI (`FROM_PYPI` in `web/python/packages.ts`), pure Python only, each
as one wheel with its address and SHA-256: openpyxl 3.1.5 with et_xmlfile 2.0.0, python-docx 1.2.0, python-pptx 1.0.2, XlsxWriter 3.3.5, pypdf 7.3.1 and
fpdf2 2.9.0. Nothing is resolved or installed by a tool, and none of their code runs during the build. A version should be some weeks old, so that a hijacked one
would have been noticed. To change one: look for reports about the new version first, compare the hash with the project's release on
GitHub or PyPI, read what is in a wheel, build, and run `web.sh test-python`.
