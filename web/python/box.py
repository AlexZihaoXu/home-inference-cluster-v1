# The Python side of one run (box.ts loads it). It runs somebody's code once and tells what came of it, as lines of JSON on
# file descriptor 1, which is the only way out of here. The code shares this interpreter, so nothing below keeps it from
# anything: these are conveniences, and tidying up. What holds is in box.ts, box.sh and the container.

import ast, base64, builtins, errno, io, json, linecache, os, sys, traceback, warnings

NAME = "<code>"
MOST_CHARS, MOST_LINES = 64 * 1024, 2_500  # a little more than the web server shows (client.ts), which cuts it exactly
TOO_MUCH = 20_000_000  # printed characters that end the run
PICTURES, SIDE, PICTURE_BYTES = 4, 1600, 4 * 1024 * 1024


def send(kind, **more):
    data = (json.dumps({"k": kind, **more}) + "\n").encode()
    while data:
        data = data[os.write(1, data):]


class Printed(io.TextIOBase):
    """Standard output or errors: both go into one stream, in order."""
    chars = lines = 0
    waiting = ["", ""]  # what kind, and a line that isn't complete yet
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
            if "\n" in s or len(Printed.waiting[1]) > 4096:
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
            send(kind, s=text.encode("utf-8", "replace").decode())


def end(why):
    Printed.give()
    send("end", why=why, chars=Printed.chars, lines=Printed.lines)


class Pictures:
    def __init__(self):
        self.given, self.left = [], 0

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
            # As sharp as fits: however large somebody makes a figure, it's drawn at this size.
            fig.savefig(to, format="png", dpi=min(150, SIDE / max(*fig.get_size_inches(), 0.1)))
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
    warnings.resetwarnings()
    warnings.simplefilter("default")
    warnings.filterwarnings("ignore", module=r"(?!__main__)")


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
    (ModuleNotFoundError, "Only Python's own library, numpy, pandas, sympy, matplotlib and Pillow are here, and nothing can be installed."),
    (FileNotFoundError, "There are no files here. Name those of the chat that you need in the call's `files`; their bytes are in files[name]."),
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


class Files(dict):
    """What was handed in, by name; the last part of a path is enough when it's clear."""

    def __missing__(self, name):
        same = [n for n in self if n.rsplit("/", 1)[-1] == str(name).rsplit("/", 1)[-1]]
        if len(same) == 1:
            return self[same[0]]
        raise KeyError(f"{name} wasn't handed in; there is {', '.join(self) or 'nothing'}")


def run(code, files):
    import matplotlib.pyplot as plt
    sys.stdout, sys.stderr, sys.stdin = Printed("out"), Printed("err"), io.StringIO()
    sys.argv = [NAME]
    linecache.cache[NAME] = (len(code), None, code.splitlines(True), NAME)
    space = {"__name__": "__main__", "__builtins__": builtins, "files": Files(files)}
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
        for n in plt.get_fignums():
            pictures.figure(plt.figure(n))
        for png in pictures.given:
            send("picture", s=base64.b64encode(png).decode())
        if pictures.left:
            send("left", n=pictures.left)
    except BaseException as err:
        send("error", s=f"A picture could not be made: {type(err).__name__}: {short(str(err), 500)}".encode("utf-8", "replace").decode())
        if why == "done":
            why = "memory" if isinstance(err, MemoryError) else "error"
    end(why)
