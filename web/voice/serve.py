# Reads texts aloud for the web server (docs/read-aloud.md), one at a time: POST /speak with { text, voice } gives the sound, 16 bits,
# one channel, 24 kHz, or nothing (204) when there is nothing to say. Whose turn it is, the web server decides. When it hangs up, the
# work ends too. A text is never written anywhere, nor the sound, and no log line is about them.

import json
import os
import select
import socket
import struct
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import words

PORT = 8494
MOST_LETTERS = 1000
MOST_BYTES = 8 * 1024
# For one text: loading the model takes a second, a long text 20.
LIMIT_S = 40
# The model takes about 0.6 GB. Nobody listens most of the day, and it's back within about a second.
IDLE_S = int(os.environ.get("IDLE_S", 30 * 60))


class Gone(Exception):
    """Nobody waits for the sound any more."""


class Model:
    def __init__(self):
        self.process = None
        self.used = time.monotonic()
        self.turn = threading.Lock()

    def end(self):
        if self.process:
            self.process.kill()
            self.process.communicate()
            self.process = None

    def read(self, size, until, gone=None):
        """So many bytes of its answer. `gone`: tells whether to stop waiting."""
        out, data, asked = self.process.stdout, b"", False
        while len(data) < size:
            wait = [out] if asked or not gone else [out, gone]
            ready = select.select(wait, [], [], max(0, until - time.monotonic()))[0]
            if not ready:
                raise TimeoutError
            if out in ready:
                part = os.read(out.fileno(), min(size - len(data), 1 << 20))
                if not part:
                    raise EOFError
                data += part
            elif hung_up(gone):
                asked = True
                self.process.stdin.write(b"stop\n")
            else:
                gone = None  # it sent something more; that isn't looked at
        if asked:
            # What's left of the answer has to come out before the next one.
            if size == 4 and (n := struct.unpack("<I", data)[0]):
                self.read(n, until)
            raise Gone
        return data

    def say(self, voice, ids, connection):
        until = time.monotonic() + LIMIT_S
        done = False
        try:
            if self.process and self.process.poll() is not None:
                self.end()
            if not self.process:
                self.process = subprocess.Popen(["/app/box.sh", "model"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, bufsize=0)
                self.read(4, until)
            self.process.stdin.write(json.dumps({"voice": voice, "ids": ids}).encode() + b"\n")
            size = struct.unpack("<I", self.read(4, until, connection))[0]
            if not size:
                raise RuntimeError("no sound")
            sound = self.read(size, until)
            done = True
            return sound
        except Gone:
            done = True
            raise
        finally:
            self.used = time.monotonic()
            if not done:
                self.end()


def hung_up(connection):
    try:
        return connection.recv(1, socket.MSG_PEEK) == b""
    except OSError:
        return True


model = Model()


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version, sys_version = "voice", ""
    timeout = 20

    def log_message(self, *args):
        pass

    def answer(self, status, body=b"", kind="application/json"):
        self.send_response(status)
        if status != 204:
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(body)
        self.close_connection = True

    def no(self, status, error):
        self.answer(status, json.dumps({"error": error}).encode())

    def do_GET(self):
        self.answer(200, b'{"ready":true}') if self.path == "/health" else self.no(404, "not found")

    def do_POST(self):
        if self.path != "/speak":
            return self.no(404, "not found")
        size = self.headers.get("Content-Length", "")
        if not size.isascii() or not size.isdigit():
            return self.no(411, "how long is it?")
        if len(size) > 6 or int(size) > MOST_BYTES:
            return self.no(413, "too long")
        try:
            job = json.loads(self.rfile.read(int(size)))
            text, voice = job["text"], job["voice"]
            assert isinstance(text, str) and voice in words.VOICES
            text.encode()
        except (ValueError, KeyError, TypeError, AssertionError, RecursionError):
            return self.no(400, "not a job")
        if len(text) > MOST_LETTERS:
            return self.no(413, "too long")
        # One that was hung up on may still be ending.
        if not model.turn.acquire(timeout=3):
            return self.no(503, "busy")
        try:
            ids = words.pieces(text, voice)
            sound = model.say(voice, ids, self.connection) if ids else b""
        except words.TooLong:
            return self.no(413, "too long")
        except Gone:
            self.close_connection = True
            return
        except Exception as err:
            print(f"voice: failed: {type(err).__name__}")
            return self.no(500, "failed")
        finally:
            model.turn.release()
        self.answer(200, sound, "application/octet-stream") if sound else self.answer(204)


class Server(ThreadingHTTPServer):
    daemon_threads = True

    def service_actions(self):  # twice a second
        if model.process and time.monotonic() - model.used > IDLE_S and model.turn.acquire(blocking=False):
            model.end()
            model.turn.release()

    def handle_error(self, request, client_address):
        pass  # a connection that broke off


print(f"voice: listening on {PORT}")
Server(("0.0.0.0", PORT), Handler).serve_forever()
