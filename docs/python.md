# Python for the chat

The model can write Python for math and pictures, and HIC runs it. The code can't reach a file, the internet or another program: it runs in
WebAssembly, inside a container that has none of these either.

- **What it has:** Python 3.14 with numpy, pandas, sympy, matplotlib and Pillow. Nothing can be installed while it runs.
- **What goes in:** the code, and the content of the chat's files that the model names, as bytes in `files` (`files["uploads/a.csv"]`). Of a document
  it's the text, and a spreadsheet gives each sheet on its own (`files["uploads/a.xlsx!Sheet1"]`, with tabs). At most 20 MB together.
- **What comes out:** what was printed, the last expression's value, the traceback of an error, and up to 4 pictures: matplotlib figures
  that are left open or saved, and Pillow images that are shown, saved or the last value.
- **Limits:** 15 s, 512 MB for Python, output cut at 2,000 lines or 50 KB, pictures at most 1,600 pixels wide or high and 4 MB each.
- **Every run starts fresh.** `open("x", "w")` works, but writes into the run's own memory, and is gone with it.
- **Turns:** two runs at the same time, one per person. Others wait, up to 90 s.

## In the chat

- The step says what goes on: "Writing Python", "Running Python", "Ran Python", or how it failed. Opened, it shows the code, what came out and
  how long it took.
- Pictures of a run that worked stand in the answer, and the model sees them too. They belong to the reply: a branch gets its own copy, and they
  go with the chat. Click one to see it large and to download it. Of a run that failed there are none.

## How it's closed off

Pyodide (Python in WebAssembly) alone isn't a sandbox: code in it can get at JavaScript, as several products had to learn. So there are
three layers, and each is built as if the one before it were already broken.

1. **JavaScript is empty** (`web/python/box.ts`). Before the code comes in, the process gives up all of Deno's permissions, and everything but
   the bare language is removed: no Deno, no `fetch`, no `eval`, no way to make code from text. The modules that lead to JavaScript are gone
   from Python too, but that's only tidiness.
2. **The process can do nothing** (`web/python/box.sh`, `filter.ts`). The kernel refuses it sockets, new processes, signals, memory shared with others,
   and every file but the program's own, which it can only read (seccomp and Landlock). It has 1 GiB of memory at most, no environment, and is
   killed at the end of its run, or at the limit. One process is kept ready, and none is used twice.
3. **The container reaches nobody** (the compose files). Its network has no way out and no address of the machine on it; only the web server is there
   too. Its disk is read-only and nothing is mounted. It has no rights and an account that nothing else uses, and limits for memory, processors and processes.

The web server takes the answer for text and pictures of a certain size and nothing more, and checks and cuts it again (`web/server/src/python/client.ts`).

## Running it

- `web.sh start dev` and `start prod` build and start it with the web server. The first build takes a few minutes and needs about 300 MB of disk.
- The web server uses it when `PYTHON_URL` is set, which the compose files do. Without it the model has no such tool. When the container is down,
  the model is told that Python isn't available, and the chat goes on.
- It takes about 450 MB of memory while nobody uses it, at most 2.5 GB, and two processors.
- `web.sh test-python` builds it, starts it closed as above, and tries to get out in every way we could think of (`web/python/test/`). Run it after every
  change of a version, and of anything in `web/python/`. It takes about seven minutes and doesn't touch dev or prod.

## New versions

Everything is pinned in `web/python/Dockerfile`: Deno and Debian by digest, Pyodide by hash. The packages come from Pyodide's own release, each
checked against the hash in its lock file. To change one: look for reports about the new version first, compare the hash with the project's release on
GitHub, build, and run `web.sh test-python`.
