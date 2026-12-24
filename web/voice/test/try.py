# Texts for the voice, good and bad, from a second container: test.sh starts both. try.py all | one

import http.client
import json
import socket
import struct
import sys
import time

LONG = "The train leaves Union Station at half past eight in the morning and arrives in Montreal shortly before two, which leaves enough time to drop your bags at the hotel and walk through the old town before dinner. " * 4


def ask(method="POST", path="/speak", body=b"", headers=None):
    c = http.client.HTTPConnection("voice", 8494, timeout=60)
    began = time.perf_counter()
    c.request(method, path, body, headers or {})
    r = c.getresponse()
    data = r.read()
    assert r.headers["Cache-Control"] == "no-store" or r.status == 501, path
    return r.status, data, time.perf_counter() - began


def speak(text, voice="af_heart"):
    return ask(body=json.dumps({"text": text, "voice": voice}).encode())


def is_(got, want, what=""):
    global bad
    if got != want:
        bad += 1
        print(f"FAILED {what}: {str(got)[:80]}, not {want!r}")


bad = 0


def good(text, voice="af_heart", least=0.0, most=99.0):
    status, sound, took = speak(text, voice)
    is_(status, 200, text[:30])
    if status != 200:
        return 0
    seconds = len(sound) / 48_000
    values = struct.unpack(f"<{len(sound) // 2}h", sound)
    is_((values[0], values[-1]), (0, 0), "begins and ends in silence")
    is_(3000 < max(values) < 32767, True, "loud enough, not cut off")
    is_(least <= seconds <= most, True, f"{seconds:.2f} s for {text[:30]!r}")
    print(f"{voice}: {len(text)} letters, {seconds:.2f} s of sound in {took:.2f} s")
    return took


good("Your weekend plan is ready.", least=1, most=2.5)
if sys.argv[1] == "one":
    sys.exit(bad)

for v in ("af_heart", "af_bella", "af_nicole", "bf_emma", "am_michael"):
    good("Your weekend plan is ready, and you can open it from any chat.", v, 2.5, 6)
good("Summary.", least=0.3, most=1.2)
good("A", most=1)
good("It costs 5 dollars and 20 cents at 10:30, or 3.5% more in the U S.", least=4, most=9)
good(LONG[:1000], least=40, most=70)
for t in ("", " ", "...", "?!", "🎉", "\n\n", "\u0000"):
    is_(speak(t)[:2], (204, b""), repr(t))

# To a shell, espeak-ng or its markup these would mean something. Here they're words, and none of them ends anything.
for t in ("$(touch /tmp/x) `id` ; id | id & id > /tmp/x", "-w /tmp/x --path=/ -f /etc/passwd", "<speak><audio src='/etc/passwd'/>Hi</speak>", "[[h@l'oU]] {b} \\x", "a\n\nb\n\n\nc", "a\u0000b", "\u202eabc\u200b", "a" * 300, "é" * 300, "... , ; : — - x"):
    is_(speak(t)[0], 200, repr(t[:40]))

for body, status in (
    (b"", 400), (b"hello", 400), (b"[]", 400), (b"5", 400), (b"null", 400), (b"\xff\xfe", 400), (b"[" * 8000, 400), (b"{}", 400),
    (b'{"text":"Hi."}', 400), (b'{"voice":"af_heart"}', 400), (b'{"text":5,"voice":"af_heart"}', 400), (b'{"text":["Hi."],"voice":"af_heart"}', 400),
    (b'{"text":"Hi.","voice":"../../etc/passwd"}', 400), (b'{"text":"Hi.","voice":["af_heart"]}', 400), (b'{"text":"Hi.","voice":{}}', 400), (b'{"text":"\\ud800","voice":"af_heart"}', 400),
    (json.dumps({"text": "a" * 1001, "voice": "af_heart"}).encode(), 413), (b" " * 8193, 413),
    (json.dumps({"text": "1234567 " * 100, "voice": "af_heart"}).encode(), 413),
):
    is_(ask(body=body)[0], status, body[:40])
is_(ask(path="/")[0], 404)
is_(ask("GET", "/speak")[0], 404)
is_(ask("GET", "/health")[:2], (200, b'{"ready":true}'))
is_(ask("PUT")[0], 501)
is_(ask(headers={"Transfer-Encoding": "chunked"})[0], 411)
is_(ask(headers={"Content-Length": "-5"})[0], 411)
is_(ask(headers={"Content-Length": "99999999999"})[0], 413)


def begin(text, whole=True):
    b = json.dumps({"text": text, "voice": "af_heart"}).encode()
    s = socket.create_connection(("voice", 8494))
    s.sendall(b"POST /speak HTTP/1.1\r\nHost: x\r\nContent-Length: %d\r\n\r\n" % len(b) + (b if whole else b[:5]))
    return s


# Whoever hangs up isn't worked for any more. (All of it would take 20 seconds.)
for after in (0, 0.02, 0.3, 1.5):
    begin(LONG[:1000]).close() if not after else None
    s = begin(LONG[:1000])
    time.sleep(after)
    s.close()
    took = good("Your weekend plan is ready.", most=2.5)
    is_(took < 3, True, f"hung up after {after} s: the next took {took:.2f} s")
# One that never sends the rest holds nobody up.
slow = begin("Hi.", whole=False)
is_(good("Your weekend plan is ready.") < 3, True, "beside a slow one")
slow.close()
# One at a time: whose turn it is, the web server decides.
s = begin(LONG[:1000])
time.sleep(0.3)
is_(speak("Hi.")[0], 503, "a second one")
s.close()
print("texts:", "fine" if not bad else f"{bad} FAILED")
sys.exit(bool(bad))
