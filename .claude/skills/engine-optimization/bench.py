#!/usr/bin/env python3
"""Measures an engine with an OpenAI-style API the way it is used: varied text, short and long prompts, one and several writers.

  bench.py run --url http://127.0.0.1:8080/v1 --name mine --text DIR [--quick] [--out mine.json]
  bench.py compare old.json new.json

--text: a folder with varied text and code; pieces of it are the prompts. Three codes are hidden in each prompt, and the answer must name
them. The key, if one is needed, comes from the environment variable BENCH_KEY. Starting and stopping engines isn't its job.
Only the standard library. Nothing is kept but numbers.
"""
import argparse, http.client, json, os, pathlib, random, re, statistics, sys, threading, time
from urllib.parse import urlsplit

WRITE = {  # Several of a kind, so that four writers don't write the same.
    "story": [f"Write a long story in plain prose about a lighthouse whose lamp has gone out. The hero is called {n}. At least 2000 words." for n in ("Marisol", "Thaddeus", "Ingeborg", "Kwabena")],
    "chat": ["Explain how vaccines work, for someone who knows no biology, and what people often get wrong about them.",
             "I have two job offers: one pays more, one is closer to home. Help me decide, with the questions I should ask myself.",
             "Compare three ways to learn a language as an adult, with a plan for the first eight weeks of each.",
             "Why is the sky blue and the sunset red? Explain it properly, step by step."],
    "code": ["Write a complete Tetris game in a single HTML file, with levels, a preview and a high score table.",
             "Write a small HTTP server library in Go: a router with path parameters, middleware, graceful shutdown, and tests.",
             "Write a Python module that parses and evaluates spreadsheet formulas, with ranges, common functions and error values.",
             "Write a text editor for the terminal in C, with search, undo and syntax colours."],
}


class Engine:
    def __init__(self, url, model, sampling):
        self.sampling = sampling  # Always sent: engines have different defaults.
        u = urlsplit(url)
        self.host, self.port, self.tls, self.path = u.hostname, u.port, u.scheme == "https", u.path.rstrip("/")
        self.head = {"Content-Type": "application/json"}
        if os.environ.get("BENCH_KEY"):
            self.head["Authorization"] = "Bearer " + os.environ["BENCH_KEY"]
        self.model = model or self.call("GET", "/models")["data"][0]["id"]

    def connect(self):
        return (http.client.HTTPSConnection if self.tls else http.client.HTTPConnection)(self.host, self.port, timeout=900)

    def call(self, method, path):
        c = self.connect()
        c.request(method, self.path + path, headers=self.head)
        return json.loads(c.getresponse().read())

    def ask(self, messages, most, **more):
        """One streamed answer: its text, when each piece came, how many tokens."""
        c = self.connect()
        body = {"model": self.model, "stream": True, "stream_options": {"include_usage": True}, "messages": messages, "max_tokens": most, **self.sampling, **more}
        start = time.time()
        c.request("POST", self.path + "/chat/completions", json.dumps(body), self.head)
        r = c.getresponse()
        if r.status != 200:
            raise RuntimeError(f"{r.status}: {r.read()[:300]!r}")
        text, calls, marks, usage = "", "", [], None
        for line in r:
            line = line.decode().strip()
            if not line.startswith("data:") or line.endswith("[DONE]"):
                continue
            e = json.loads(line[5:])
            if "error" in e:
                raise RuntimeError(str(e["error"])[:300])
            for ch in e.get("choices", []):
                d = ch.get("delta", {})
                text += d.get("content") or ""
                for t in d.get("tool_calls") or []:
                    calls += (t.get("function") or {}).get("arguments") or ""
                if d.get("content") or d.get("reasoning_content") or d.get("tool_calls"):
                    marks.append(time.time())
            usage = e.get("usage") or usage
        if not usage or not marks:
            raise RuntimeError("no answer, or no token counts at its end")
        return {"text": text, "calls": calls, "marks": marks, "first": marks[0] - start, "read": usage["prompt_tokens"], "wrote": usage["completion_tokens"],
                "cached": (usage.get("prompt_tokens_details") or {}).get("cached_tokens") or 0}


def speed(a, begin=0.0, end=9e99):
    """Tokens a second between two moments. A piece can hold several tokens, so they are counted by share."""
    m = [t for t in a["marks"] if begin <= t <= end]
    return (len(m) - 1) / len(a["marks"]) * a["wrote"] / (m[-1] - m[0]) if len(m) > 2 and m[-1] > m[0] else 0.0


def user(text):
    return [{"role": "user", "content": text}]


def at_once(jobs):
    out = [None] * len(jobs)

    def one(i):
        try:
            out[i] = jobs[i]()
        except Exception as e:
            out[i] = e
    threads = [threading.Thread(target=one, args=(i,)) for i in range(len(jobs))]
    [t.start() for t in threads]
    [t.join() for t in threads]
    for o in out:
        if isinstance(o, Exception):
            raise o
    return out


def run(o):
    e, rng, rows = Engine(o.url, o.model, o.sampling), random.Random(o.seed), []
    files = sorted(p for p in pathlib.Path(o.text).rglob("*") if p.is_file() and p.suffix in {".md", ".txt", ".ts", ".tsx", ".go", ".py", ".rs", ".c", ".cpp", ".h", ".html", ".css"} and "node_modules" not in p.parts)
    rng.shuffle(files)
    source = "\n".join(p.read_text(errors="replace")[:20000] for p in files)

    def add(what, value, unit, **more):
        rows.append({"what": what, "value": round(value, 2), "unit": unit, **more})
        print(f"{what:32} {value:9.1f} {unit}", " ".join(f"{k}={v}" for k, v in more.items()), flush=True)

    def write(kind, n, first=0):
        a = at_once([lambda i=i: e.ask(user(WRITE[kind][(first + i) % 4]), o.tokens) for i in range(n)])
        begin, end = max(x["marks"][0] for x in a), min(x["marks"][-1] for x in a)
        pause = max(max((y - x for x, y in zip(s["marks"], s["marks"][1:])), default=0) for s in a)
        add(f"write {kind} x{n}", sum(speed(x, begin, end) for x in a), "tok/s", longest_pause=round(pause, 2))

    def prompt(tokens):
        size = int(tokens * 3.3)
        if size > len(source):
            sys.exit(f"--text has {len(source)} characters, a prompt of {tokens} tokens needs {size}")
        at = rng.randrange(len(source) - size + 1)
        body, codes = source[at:at + size], [str(rng.randrange(10000, 99999)) for _ in range(3)]
        h = size // 2  # A number at the very start, so that nothing is known from an earlier prompt.
        return codes, f"Notes {rng.random()}\nThe first code is {codes[0]}.\n{body[:h]}\nThe second code is {codes[1]}.\n{body[h:]}\nThe third code is {codes[2]}.\n\nWhat are the first, second and third code? Answer with the three numbers only."

    def right(a, codes):
        return "yes" if re.findall(r"\d{5}", a["text"])[:3] == codes else "NO"

    e.ask(user("Say hello."), 30)
    for turn in range(1 if o.quick else 2):
        for kind in WRITE:
            write(kind, 1, turn)
    for n in () if o.quick else o.writers:
        for kind in WRITE:
            write(kind, n)
    for tokens in o.read[:1] if o.quick else o.read:
        codes, p = prompt(tokens)
        a = e.ask(user(p), 2000)
        add(f"read {tokens}", (a["read"] - a["cached"]) / a["first"], "tok/s", tokens=a["read"], seconds=round(a["first"], 2), codes_right=right(a, codes))
    if not o.quick:
        codes, p = prompt(o.deep)  # A long conversation, and a second question in it.
        a = e.ask(user(p), 2000)
        b = e.ask(user(p) + [{"role": "assistant", "content": a["text"]}, {"role": "user", "content": "Now explain in at least 900 words what these notes are about."}], o.tokens)
        add(f"first word, turn 2 after {o.deep}", b["first"], "s", known=b["cached"], tokens=b["read"], codes_right=right(a, codes))
        add(f"write after {o.deep}", speed(b), "tok/s")
        many = [prompt(o.deep // 2) for _ in range(max(o.writers))]
        start = time.time()
        got = at_once([lambda p=p: e.ask(user(p), 2000) for _, p in many])
        add(f"{len(many)} prompts of {o.deep // 2} at once", time.time() - start, "s", codes_right="yes" if all(right(a, c) == "yes" for a, (c, _) in zip(got, many)) else "NO")
    tool = {"type": "function", "function": {"name": "get_weather", "description": "The weather in a city", "parameters": {"type": "object", "properties": {"city": {"type": "string"}, "days": {"type": "integer"}}, "required": ["city", "days"]}}}
    a = e.ask(user("What will the weather be in Lisbon over the next 3 days? Use the tool."), 1000, tools=[tool])
    try:
        ok = json.loads(a["calls"]) == {"city": "Lisbon", "days": 3}
    except ValueError:
        ok = False
    add("tool call", float(ok), "right")
    pathlib.Path(o.out or o.name + ".json").write_text(json.dumps({"name": o.name, "model": e.model, "sampling": o.sampling, "when": time.strftime("%Y-%m-%d %H:%M"), "rows": rows}, indent=1))


def compare(o):
    old, new = (json.loads(pathlib.Path(p).read_text()) for p in (o.old, o.new))

    def table(j):
        t = {}
        for r in j["rows"]:
            t.setdefault((r["what"], r["unit"]), []).append(r)
        return t
    a, b = table(old), table(new)
    print(f"{'':32} {old['name'][:12]:>12} {new['name'][:12]:>12}   new is      spread between runs")
    for k in a:
        if k not in b:
            continue
        x, y = ([r["value"] for r in t[k]] for t in (a, b))
        mx, my = statistics.mean(x), statistics.mean(y)
        gain = (my / mx - 1 if k[1] != "s" else mx / my - 1) * 100 if mx and my else 0
        spread = max((max(v) - min(v)) / statistics.mean(v) * 100 if len(v) > 1 and statistics.mean(v) else 0 for v in (x, y))
        wrong = " WRONG CODES" if any(r.get("codes_right") == "NO" for r in a[k] + b[k]) else ""
        print(f"{k[0]:32} {mx:12.1f} {my:12.1f}  {gain:+6.1f}% {k[1]:6} {f'{spread:.0f}%' if spread else 'one run'}{wrong}")


p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
s = p.add_subparsers(dest="do", required=True)
r = s.add_parser("run")
r.add_argument("--url", required=True)
r.add_argument("--name", required=True)
r.add_argument("--text", required=True)
r.add_argument("--model")
r.add_argument("--out")
r.add_argument("--quick", action="store_true", help="one writer, one prompt")
r.add_argument("--tokens", type=int, default=1200, help="written per answer")
r.add_argument("--writers", type=lambda v: [int(x) for x in v.split(",")], default=[2, 4])
r.add_argument("--read", type=lambda v: [int(x) for x in v.split(",")], default=[2000, 8000, 32000])
r.add_argument("--deep", type=int, default=80000)
r.add_argument("--sampling", type=json.loads, default={"temperature": 1.0, "top_p": 1.0}, help="as JSON, the same for all engines")
r.add_argument("--seed", type=int, default=27)
c = s.add_parser("compare")
c.add_argument("old")
c.add_argument("new")
o = p.parse_args()
run(o) if o.do == "run" else compare(o)
