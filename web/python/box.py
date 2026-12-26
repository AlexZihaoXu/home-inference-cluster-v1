# The Python side of one run (box.ts loads it). It runs somebody's code once and tells what came of it, as lines of JSON on
# file descriptor 1, which is the only way out of here. The code shares this interpreter, so nothing below keeps it from
# anything: these are conveniences, and tidying up. What holds is in box.ts, box.sh and the container.

import ast, base64, builtins, errno, gc, io, json, linecache, os, stat, sys, traceback, warnings
from time import monotonic

NAME = "<code>"
MOST_CHARS, MOST_LINES = 64 * 1024, 2_500  # a little more than the web server shows (client.ts), which cuts it exactly
TOO_MUCH = 20_000_000  # printed characters that end the run
SOON = 0.1  # seconds: who watches sees a line that isn't complete, if nothing was sent for that long
PICTURES, SIDE, PICTURE_BYTES = 4, 1600, 4 * 1024 * 1024
# The folder of a run, in its own memory as every file here: what was handed in is there at its path, and what the code saves
# in out/ goes to the chat.
WORK, OUT = "/work", "/work/out"
FILES, FILES_BYTES, PIECE = 10, 30 * 1024 * 1024, 768 * 1024


def send(kind, **more):
    data = (json.dumps({"k": kind, **more}) + "\n").encode()
    while data:
        data = data[os.write(1, data):]


class Printed(io.TextIOBase):
    """Standard output or errors: both go into one stream, in order."""
    chars = lines = 0
    waiting = ["", ""]  # what kind, and a line that isn't complete yet
    sent = 0.0
    encoding, errors = "utf-8", "replace"

    def __init__(self, kind):
        self.kind = kind

    def writable(self):
        return True

    def write(self, s):
        if not isinstance(s, str):
            raise TypeError(f"write() argument must be str, not {type(s).__name__}")
        room = MOST_CHARS - Printed.chars if Printed.lines <= MOST_LINES else 0
        Printed.chars += len(s)
        Printed.lines += s.count("\n")
        if room > 0:
            if Printed.waiting[0] != self.kind:
                Printed.give()
                Printed.waiting[0] = self.kind
            Printed.waiting[1] += s[:room]
            if "\n" in s or len(Printed.waiting[1]) > 4096 or monotonic() - Printed.sent > SOON:
                Printed.give()
        if Printed.chars > TOO_MUCH:
            end("output")
            while True:  # until run.ts has ended it
                pass
        return len(s)

    def flush(self):
        Printed.give()

    @staticmethod
    def give():
        kind, text = Printed.waiting
        Printed.waiting[1] = ""
        if text:
            Printed.sent = monotonic()
            send(kind, s=text.encode("utf-8", "replace").decode())


def end(why):
    Printed.give()
    send("end", why=why, chars=Printed.chars, lines=Printed.lines)


class Pictures:
    def __init__(self):
        self.given, self.left = [], 0
        self.saved = []  # figures that the code saved: it means them to be seen, also when it closes them then
        self.quiet = False

    def save(self, fig):
        if any(f is fig for f in self.saved):
            return
        if len(self.saved) < PICTURES:
            self.saved.append(fig)
        else:
            self.left += 1

    def add(self, make):
        if len(self.given) >= PICTURES:
            self.left += 1
            return
        png = make()
        if len(png) > PICTURE_BYTES:
            self.left += 1
        else:
            self.given.append(png)

    def image(self, im):
        def make():
            small = im.copy() if max(im.size) <= SIDE else im.resize([max(1, round(n * SIDE / max(im.size))) for n in im.size])
            if small.mode not in ("1", "L", "LA", "P", "RGB", "RGBA"):
                small = small.convert("RGB")
            to = io.BytesIO()
            small.save(to, "PNG")
            return to.getvalue()
        self.add(make)

    def figure(self, fig):
        def make():
            to = io.BytesIO()
            size, box = fig.get_size_inches(), None
            # With what stands beside the axes, and without empty edges; unless something is far away from the rest.
            around = fig.get_tightbbox()
            if 0 < around.width <= 2 * size[0] and 0 < around.height <= 2 * size[1]:
                box = around.padded(0.2)
                size = box.width, box.height
            # As sharp as fits: however large somebody makes a figure, it's drawn at this size.
            fig.savefig(to, format="png", dpi=min(150, (SIDE - 2) / max(*size, 0.1)), bbox_inches=box)
            return to.getvalue()
        self.add(make)


pictures = Pictures()


def prepare():
    """What takes long, before there is any code to run."""
    warnings.simplefilter("ignore")
    import matplotlib
    matplotlib.use("agg")
    import matplotlib.pyplot as plt, numpy, pandas, sympy
    from PIL import Image
    fig = plt.figure()  # builds the list of fonts
    fig.add_subplot().set_title("a")
    fig.savefig(io.BytesIO(), format="png")
    plt.close("all")
    plt.show = lambda *a, **k: None  # figures left open are shown at the end
    Image.Image.show = lambda self, *a, **k: pictures.image(self)
    # What is saved is shown too: there's no other place where it could go.
    from matplotlib.figure import Figure
    save_figure, save_image, open_image = Figure.savefig, Image.Image.save, Image.open

    def savefig(self, *a, **k):
        was, pictures.quiet = pictures.quiet, True
        try:
            return save_figure(self, *a, **k)
        finally:
            pictures.quiet = was
            if not was:
                pictures.save(self)

    def save(self, fp, *a, **k):
        r = save_image(self, fp, *a, **k)
        if not pictures.quiet and isinstance(fp, (str, os.PathLike)):
            pictures.image(self)
        return r

    Figure.savefig, Image.Image.save = savefig, save
    # (Pillow takes bytes for the name of a file.)
    Image.open = lambda fp, *a, **k: open_image(io.BytesIO(fp) if isinstance(fp, bytes) else fp, *a, **k)
    warnings.resetwarnings()
    warnings.simplefilter("default")
    for kind in (DeprecationWarning, PendingDeprecationWarning, FutureWarning, ResourceWarning):
        warnings.simplefilter("ignore", kind)


GONE = ("js", "pyodide_js", "pyodide", "_pyodide", "_pyodide_core", "pyodide_http", "micropip", "ctypes", "_ctypes", "webbrowser")


class Gone:
    @staticmethod
    def find_spec(name, path=None, target=None):
        if name.split(".")[0] in GONE:
            raise ModuleNotFoundError(f"No module named {name!r} (this Python can only compute and draw)", name=name)


def close():
    """The bridge to JavaScript goes. box.ts has already made sure that there's nothing on the other side."""
    for name in list(sys.modules):
        if name.split(".")[0] in GONE:
            del sys.modules[name]
    sys.meta_path[:] = [Gone, *(f for f in sys.meta_path if "pyodide" not in type(f).__module__)]


def short(text, most):
    return text if len(text) <= most else f"{text[: most // 2]}\n[... {len(text) - most} characters left out ...]\n{text[-most // 2 :]}"


HINTS = (
    (ModuleNotFoundError, "Only Python's own library, numpy, pandas, sympy, matplotlib, Pillow, openpyxl, xlsxwriter, docx, pptx, pypdf, fpdf and lxml are here, and nothing can be installed."),
    (FileNotFoundError, "Only files of the chat that you name in the call's `files` are here, at their paths."),
)


def explain(err):
    """The traceback without this file's part, and of the libraries only where it was raised."""
    said = traceback.TracebackException(type(err), err, err.__traceback__, compact=True)
    seen, todo = set(), [said]
    while todo:
        t = todo.pop()
        if t is None or id(t) in seen:
            continue
        seen.add(id(t))
        frames = [f for f in t.stack if f.filename != __file__]
        own = [f for f in frames if f.filename == NAME]
        kept = own + frames[-1:] if frames and frames[-1].filename != NAME else own
        t.stack = traceback.StackSummary.from_list(kept)
        for before in ("__cause__", "__context__"):  # what went wrong inside a library first
            c = getattr(t, before)
            if c and not any(f.filename == NAME for f in c.stack):
                setattr(t, before, None)
        todo += [t.__cause__, t.__context__]
    text = short("".join(said.format()).rstrip(), 8_000)
    hint = next((h for kind, h in HINTS if isinstance(err, kind)), None)
    if isinstance(err, FileNotFoundError) and real:
        hint += f" This time: {short(', '.join(real), 500)}."
    if hint is None and isinstance(err, OSError) and err.errno in (errno.EHOSTUNREACH, errno.ECONNREFUSED, errno.ENETUNREACH) or type(err).__name__ in ("URLError", "HTTPError"):
        hint = "There is no internet here."
    return f"{text}\n({hint})" if hint else text


def value(v):
    from PIL import Image
    from matplotlib.figure import Figure
    if v is None or isinstance(v, Figure) or (type(v).__module__ or "").startswith("matplotlib."):
        return
    several = v if isinstance(v, (list, tuple)) and v and len(v) <= 100 and all(isinstance(x, Image.Image) for x in v) else [v]
    if isinstance(several[0], Image.Image):
        for im in several:
            pictures.image(im)
    else:
        send("value", s=short(repr(v), 20_000).encode("utf-8", "replace").decode())


class Content(bytes):
    """The bytes of a file, which can also be read like an open file: pd.read_csv(files[name]), Image.open(files[name])."""
    mode = "rb"

    def __getattr__(self, name):
        if name.startswith("__") or not hasattr(io.BytesIO, name):
            raise AttributeError(f"'bytes' object has no attribute {name!r}")
        f = self.__dict__.get("_open")
        if f is None or f.closed:
            f = self.__dict__["_open"] = io.BytesIO(self)
        return getattr(f, name)


real = []  # the files that are there at their paths


class Files(dict):
    """What was handed in, by name; the last part of a path is enough when it's clear. A text for what has one, else the bytes."""

    def __getitem__(self, name):
        if name not in self:
            same = [n for n in dict.fromkeys([*self, *real]) if n == name] or [n for n in dict.fromkeys([*self, *real]) if n.rsplit("/", 1)[-1] == str(name).rsplit("/", 1)[-1]]
            name = same[0] if len(same) == 1 else self._missing(name)
            if name not in self:
                with open(os.path.join(WORK, name), "rb") as f:
                    return Content(f.read())
        content = super().__getitem__(name)
        getattr(content, "__dict__", {}).pop("_open", None)  # each time from its beginning
        return content

    def get(self, name, default=None):
        try:
            return self[name]
        except KeyError:
            return default

    def _missing(self, name):
        raise KeyError(f"{name} wasn't handed in; there is {', '.join(dict.fromkeys([*self, *real])) or 'nothing'}")


def place(files):
    """Puts what was handed in where the code finds it, and makes out/."""
    os.makedirs(OUT)
    os.chdir(WORK)
    for name, content in files.items():
        path = os.path.normpath(os.path.join(WORK, name))
        if not path.startswith(WORK + "/") or path == OUT:
            continue
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as f:
            f.write(content)
        real.append(name)


def saved(top):
    """The files below a folder, as (path in it, size), and how many things there aren't files. No link is followed."""
    found, odd, todo = [], 0, [top]
    while todo and len(found) + odd < 1000:
        folder = todo.pop()
        for name in sorted(os.listdir(folder)):
            path = os.path.join(folder, name)
            try:
                s = os.lstat(path)
            except OSError:  # a name that is too long is made here, but can't be found again
                odd += 1
                continue
            if stat.S_ISDIR(s.st_mode):
                todo.append(path)
            elif stat.S_ISREG(s.st_mode):
                found.append((os.path.relpath(path, top), s.st_size, s.st_mtime_ns))
            else:
                odd += 1
    return found, odd


def give(before):
    """What the code saved in out/, piece by piece. What it saved elsewhere is lost, and it should know."""
    found, over = saved(OUT) if stat.S_ISDIR(os.lstat(OUT).st_mode) else ([], 0)
    count = total = 0
    # (The chat can have a folder of that name too: what came from there and is as it was, isn't new.)
    found = [f for f in found if before.get(f"out/{f[0]}") != [*f[1:]]]
    for name, size, _ in sorted(found):
        if count == FILES or total + size > FILES_BYTES:
            over += 1
            continue
        count, total = count + 1, total + size
        send("file", s=name.encode("utf-8", "replace").decode(), n=size)
        with open(os.path.join(OUT, name), "rb") as f:
            for _ in range(0, size, PIECE):
                send("part", s=base64.b64encode(f.read(PIECE)).decode())
    if over:
        send("over", n=over)
    if not found and not over:
        # (Pictures that are saved are shown.)
        lost = [n for n, *is_now in saved(WORK)[0] if before.get(n) != is_now and not n.lower().endswith((".png", ".jpg", ".jpeg", ".gif", ".webp"))]
        if lost:
            send("err", s=f"(Only in this run's memory, and gone now: {short(', '.join(lost), 500)}. Save into out/ what should become a file of the chat.)\n".encode("utf-8", "replace").decode())


def run(code, files, at_paths):
    import matplotlib.pyplot as plt
    place(at_paths)
    at_paths.clear()
    before = {n: is_now for n, *is_now in saved(WORK)[0]}
    sys.stdout, sys.stderr, sys.stdin = Printed("out"), Printed("err"), io.StringIO()
    sys.argv = [NAME]
    linecache.cache[NAME] = (len(code), None, code.splitlines(True), NAME)
    space = {"__name__": "__main__", "__builtins__": builtins, "files": Files({n: Content(b) for n, b in files.items()})}
    why = "done"
    reserve = bytearray(16 * 1024 * 1024)  # to be able to say so when memory has run out
    try:
        tree = ast.parse(code, NAME)
        last = tree.body.pop() if tree.body and isinstance(tree.body[-1], ast.Expr) else None
        exec(compile(tree, NAME, "exec"), space)
        if last:
            v = eval(compile(ast.Expression(last.value), NAME, "eval"), space)
            Printed.give()
            value(v)
    except SystemExit:
        pass
    except BaseException as err:
        del reserve
        why = "memory" if isinstance(err, MemoryError) else "error"
        if why == "memory":
            traceback.clear_frames(err.__traceback__)
            space.clear()
        Printed.give()
        send("error", s=explain(err).encode("utf-8", "replace").decode())
        err.__traceback__ = None
    try:
        pictures.quiet = True
        last = [plt.figure(n) for n in plt.get_fignums()]
        for fig in [*pictures.saved, *(f for f in last if not any(f is s for s in pictures.saved))]:
            pictures.figure(fig)
        for png in pictures.given:
            send("picture", s=base64.b64encode(png).decode())
        if pictures.left:
            send("left", n=pictures.left)
    except BaseException as err:
        send("error", s=f"A picture could not be made: {type(err).__name__}: {short(str(err), 500)}".encode("utf-8", "replace").decode())
        if why == "done":
            why = "memory" if isinstance(err, MemoryError) else "error"
    if why == "done":  # of a run that failed they'd be half written
        try:
            v = last = None
            space.clear()  # closes what is still open
            gc.collect()
            give(before)
        except BaseException as err:
            send("error", s=f"The files in out/ could not be read: {type(err).__name__}: {short(str(err), 500)}".encode("utf-8", "replace").decode())
            why = "memory" if isinstance(err, MemoryError) else "error"
    end(why)
