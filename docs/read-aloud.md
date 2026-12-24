# Reading answers aloud

Under every finished answer there is a speaker, after Copy, Retry and Branch. It reads the answer in a natural voice; a second press stops it at once.
The voice is Kokoro-82M, which runs on HIC's own server. No text leaves it, and neither the text nor the sound is kept.

- **The button** has three states: a speaker; a square in a turning arc while the sound is being made; a square in a ring while it's read. The ring is
  as strong as the voice is loud at that moment. For people who want less motion, both stand still.
- **It begins** about 2 seconds after the press, with the first sentence or so, and makes the next ones meanwhile. After half an hour without
  listeners the first one takes a second longer.
- **It stops** when another answer is read, when one leaves the chat, and with a press.
- **The voice** is chosen in Settings, General: Heart (the default), Bella, Nicole, Emma (British) and Michael, and one can hear each there. They're
  the better ones in English by the makers' own marks: A, A-, B-, B- and C+, which is the best a male one got. The choice is kept in the browser.

## What is read

- Normal text, headings and list items, with a pause after each. Of a link its text. Code in a sentence only when it's a name or short words, a
  formula only when it's as simple as "x = 5". "$5M", "20 °C", "e.g." and years are said as one would say them.
- Not read: code blocks, tables, widgets, pictures, other formulas, addresses, sources, footnotes, emoji, thinking and steps. An answer that has
  nothing else has no button.
- Only English. In an English answer, words in another script are left out. An answer in another language has the button, which says "Only English can
  be read aloud for now." The page guesses the language from the script and the small words of each language.

All of this is worked out in the browser (`web/ui/src/read-aloud/text.ts`, `spoken.ts`).

## How it goes

1. The page cuts the text into pieces of at most 240 letters and asks for one after the other (`POST /api/read-aloud`). The first is short, and each
   is only as long as what is ready takes to be heard, so there is no gap. It makes at most 25 seconds ahead.
2. The web server lets signed-in people in, from its own page, with at most 500 letters and one of the five voices. The voice reads one piece at a
   time: people take turns, nobody has more than one piece in work and two waiting, and at most eight wait in all, for up to 30 s. A piece takes about
   0.4 times as long to make as to hear. When two people start at the same moment, there can be a pause of a second or so in the beginning, and the
   button shows it.
3. The container turns the text into sounds (espeak-ng), and those into 16-bit samples (the model). When someone stops, the work ends there too.
4. The page puts the pieces one behind the other on the clock of the browser's audio (`player.ts`). They begin and end in silence, so nothing clicks.
   It's Web Audio and not an `<audio>` element: that plays pieces without a gap, starts in the press itself, as phones want it, and needs nothing new
   in the page's Content-Security-Policy. Safari is told that this is playback, or an iPhone that is on silent would play nothing. By WebKit's notes
   that also lets it go on with the screen off (not tried on a phone yet).

## How it's closed off

- **The two programs that work on what people send can do nothing else** (`web/voice/box.sh`, `filter.py`). espeak-ng is a C program that gets
  anyone's text; the model gets numbers. The kernel refuses both sockets, new processes, signals and every file but their own, which they can only
  read (seccomp and Landlock). espeak-ng has 128 MB and 5 s of computing.
- The text goes to espeak-ng on standard input, never through a shell, and without the signs that are commands to it.
- **The container reaches nobody** (the compose files): a network without a way out, on which only the web server is; a read-only disk with nothing
  mounted; no rights, and an account that nothing else uses.
- **Nothing is kept.** The text and the sound are in memory only, in the browser, the web server and the container. No log line is about them, and the
  answers say `Cache-Control: no-store`.
- onnxruntime reports to Microsoft how it's used, on Linux too since 2026. That's switched off (`ORT_DISABLE_TELEMETRY`), and it couldn't open a
  connection.

## Running it

- `web.sh start dev` and `start prod` build and start it with the web server. The first build fetches about 150 MB; the image has 400 MB. **ARM
  only**, as the central server is: another machine needs the other two wheels in the Dockerfile.
- The web server uses it when `VOICE_URL` is set, which the compose files do. Without it, or when the container is down, the button isn't there, and
  the rest of HIC goes on as ever. A page that is open already says that it isn't available right now.
- **Memory:** 15 MB while nobody listens, about 0.6 GB while someone does, 0.85 GB at most in the tests, 1.5 GB allowed. The model runs in a process
  of its own, which ends after 30 minutes without work: that gives all of it back, and loading it again takes one second.
- **Processors:** two, with a quarter of the usual share, so that everything else goes first.
- `web.sh test-voice` builds it, starts it closed as above, tries good and bad texts, and tries to get out of it (`web/voice/test/`). Run it after
  every change of a version, and of anything in `web/voice/`. It takes 90 seconds and doesn't touch dev or prod.

## What it's made of

Everything is pinned in `web/voice/Dockerfile`: Debian by digest and day, the rest by hash. To change one: look for reports about the new version
first, compare the hash with the project's own release, build, and run `web.sh test-voice`.

- **Kokoro-82M** v1.0 by hexgrad, Apache-2.0: the 8-bit model and the voices as onnx-community publishes them. The voices' numbers were compared with
  those in the official files. A new voice needs a line in the Dockerfile, in `words.py` and in `web/server/src/read-aloud/voice.ts`.
- **onnxruntime** (MIT) and **numpy** (BSD), from PyPI. No other Python packages, and nothing from Hugging Face but these files.
- **espeak-ng** from Debian, GPL-3.0. It runs unchanged and as a program of its own, which gets text and gives text; nothing of HIC is linked with it.
  Whoever passes the image on to others has to offer them its source too, which Debian publishes.
- The table that turns espeak-ng's notation into the model's comes from **misaki** by hexgrad, Apache-2.0 (`words.py`).
