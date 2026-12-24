# The model, in a process of its own: serve.py starts it when there is something to say, and ends it when nobody has listened for a
# while, which gives back all of its memory. It gets numbers, never the text.
# In, a line each: {"voice", "ids": [[...], ...]}, or "stop" for the one it's working on. Out, for each: the length in 4 bytes, then
# the sound, 16 bits at 24 kHz. Nothing (0) for one that was stopped or didn't work.

import json
import os
import struct
import sys
import threading

sys.path.insert(0, "/app/packages")
import numpy as np  # noqa: E402
import onnxruntime as ort  # noqa: E402

RATE = 24_000
# Quieter than this is silence, at both ends; a little of it stays, so that no breath is cut off.
SILENCE, KEEP, FADE = 0.01, RATE // 40, RATE // 200

out = sys.stdout.buffer


def load():
    o = ort.SessionOptions()
    o.intra_op_num_threads, o.inter_op_num_threads = 2, 1
    # A thread without work sleeps instead of spinning: the others on this machine need the processor.
    o.add_session_config_entry("session.intra_op.allow_spinning", "0")
    o.log_severity_level = 4
    return ort.InferenceSession("/app/model/model_quantized.onnx", o, providers=["CPUExecutionProvider"])


def trimmed(a):
    """Without the silence around it, and beginning and ending at 0, so that nothing clicks."""
    loud = np.flatnonzero(np.abs(a) > SILENCE)
    if not loud.size:
        return a[:0]
    a = a[max(loud[0] - KEEP, 0): loud[-1] + KEEP].copy()
    n = min(FADE, a.size)
    ramp = np.linspace(0, 1, n, dtype=np.float32)
    a[:n] *= ramp
    a[a.size - n:] *= ramp[::-1]
    return a


def say(model, voices, job, options):
    sound = b""
    try:
        name = job["voice"]
        if name not in voices:
            voices[name] = np.fromfile(f"/app/model/{name}.bin", np.float32).reshape(510, 1, 256)
        parts = []
        for ids in job["ids"]:
            a = model.run(None, {
                "input_ids": np.array([[0, *ids, 0]], np.int64), "style": voices[name][len(ids) - 1], "speed": np.ones(1, np.float32),
            }, options)[0].ravel()
            parts.append(trimmed(a))
        a = np.concatenate(parts)
        if np.isfinite(a).all():
            sound = (np.clip(a, -1, 1) * 32767).astype("<i2").tobytes()
    except Exception:  # stopped, or it doesn't fit into the memory
        sound = b""
    out.write(struct.pack("<I", len(sound)) + sound)
    out.flush()


def main():
    model, voices, options = load(), {}, None
    out.write(struct.pack("<I", 0))  # ready
    out.flush()
    for line in sys.stdin:
        if line == "stop\n":
            if options:
                options.terminate = True
            continue
        options = ort.RunOptions()
        threading.Thread(target=say, args=(model, voices, json.loads(line), options), daemon=True).start()
    os._exit(0)  # serve.py is gone


main()
