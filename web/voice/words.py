# From a text to the numbers of its sounds, which the model takes. espeak-ng says how the words sound; it runs as a program of its
# own (box.sh) and gets the text on standard input. The model was trained on another notation than espeak-ng writes: TABLE is how
# misaki, the project's own tool, turns one into the other (misaki/espeak.py, Apache-2.0).

import json
import re
import subprocess

VOICES = ("af_heart", "af_bella", "af_nicole", "bf_emma", "am_michael")
# Sounds in one go of the model. It takes 510, but needs more memory the more there are: 0.8 GB for 400.
MOST_AT_ONCE = 400
# Of one text: numbers and signs are much longer spoken than written.
MOST = 1000

with open("/app/model/config.json", encoding="utf-8") as f:
    VOCAB = json.load(f)["vocab"]

TABLE = sorted({
    "ʔˌn\u0329": "ʔn", "ʔn\u0329": "ʔn", "a^ɪ": "I", "a^ʊ": "W", "d^ʒ": "ʤ", "e^ɪ": "A", "e": "A", "t^ʃ": "ʧ", "ɔ^ɪ": "Y", "ə^l": "ᵊl",
    "ʲo": "jo", "ʲə": "jə", "ʲ": "", "ɚ": "əɹ", "r": "ɹ", "x": "k", "ç": "k", "ɐ": "ə", "ɬ": "l", "\u0303": "",
}.items(), key=lambda pair: -len(pair[0]))
AMERICAN = (("o^ʊ", "O"), ("ɜːɹ", "ɜɹ"), ("ɜː", "ɜɹ"), ("ɪə", "iə"), ("ː", ""))
# These come before TABLE, which would take them apart.
BRITISH = (("e^ə", "ɛː"), ("i^ə", "ɪə"), ("iə", "ɪə"), ("ə^ʊ", "Q"))

# What espeak-ng gets: letters, digits and these. To it "<" and "[[" are commands.
STRANGE = re.compile(r"[^\w\s.,!?;:…—'%&$€£+=/@#°-]|_")
# Where one pauses. Not inside a number or a name (3.5, 10:30, U.S.).
PAUSE = re.compile(r"(\s*(?:[.!?…]+|[,;:]|—|\s-)+)(?=\s|$)")


class TooLong(Exception):
    pass


def sounds(text, british):
    """The text in the model's notation, with the pauses it had."""
    text = " ".join(STRANGE.sub(" ", text.replace("’", "'").replace("—", " — ")).split())
    parts = PAUSE.split(text)
    clauses = [" ".join(p.split()) for p in parts[0::2]]
    marks = [m.strip().replace(" ", "") for m in parts[1::2]] + [""]
    # A line for each clause and an empty one after it: espeak-ng makes one line or several of each.
    said = subprocess.run(
        ["/app/box.sh", "words", "-q", "--ipa", "--tie=^", "-v", "en-gb" if british else "en-us"],
        input="".join(f"{c}\n\n" for c in clauses if c).encode(), stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=10, check=True,
    ).stdout.decode("utf-8", "replace")
    spoken = iter(re.split(r"\n[ \t]*\n", said))
    out = ""
    for clause, mark in zip(clauses, marks):
        s = " ".join(next(spoken, "").split()) if clause else ""
        # One of each kind is enough: "?!" and "..." are "?" and "…".
        end = "…" if mark.startswith("...") else "—" if mark == "-" else mark[:1]
        if s:
            out += ("" if not out else " ") + notation(s, british) + end
        elif out and out[-1].isalpha():
            out += end
    return out


def notation(s, british):
    for a, b in BRITISH if british else ():
        s = s.replace(a, b)
    for a, b in TABLE:
        s = s.replace(a, b)
    s = re.sub("(\\S)\u0329", r"ᵊ\1", s).replace("\u0329", "")
    for a, b in () if british else AMERICAN:
        s = s.replace(a, b)
    return s.replace("o", "ɔ").replace("ɾ", "T").replace("ʔ", "t").replace("^", "")


def pieces(text, voice):
    """The numbers, in one go of the model or a few. None at all: there is nothing to say."""
    s = sounds(text, voice.startswith("b"))
    if len(s) > MOST:
        raise TooLong
    out = []
    while s:
        cut = len(s)
        if cut > MOST_AT_ONCE:
            cut = max(s.rfind(" ", 1, MOST_AT_ONCE), 0) or MOST_AT_ONCE
        ids = [VOCAB[c] for c in s[:cut].strip() if c in VOCAB]
        if any(i > 16 for i in ids):  # up to there it's punctuation
            out.append(ids)
        s = s[cut:].strip()
    return out
