#!/usr/bin/env python3
"""Watchdog for local model runs: stops the model before the machine gets into trouble.

Usage (as root): guard.py --unit NAME --log FILE
Watches one systemd unit and stops only that unit. Exits when the unit stops. Start it before the engine loads its model.
For AMD cards on Linux; the card with the most memory is watched. Try it once on a harmless unit with a limit that is sure to be broken:
  systemd-run --unit=try-guard sleep 60; guard.py --unit try-guard --log /tmp/guard.log --floor-ram-gib 999
The defaults are for a machine with 48 GB of RAM and a card that allows 110 degrees: set your own.

Limits (two readings in a row trip it, except the hard floor, which trips at once):
  RAM available, swap in use, GPU temperatures, free disk space, GPU resets in the kernel log.
"""
import argparse
import glob
import json
import os
import subprocess
import time


def most_memory():
    cards = []
    for f in glob.glob("/sys/bus/pci/devices/*/mem_info_vram_total"):
        with open(f) as h:
            cards.append((int(h.read()), os.path.dirname(f)))
    return max(cards)[1] if cards else ""


GPU = most_memory()
GIB = 1024 ** 3

p = argparse.ArgumentParser()
p.add_argument("--unit", required=True)
p.add_argument("--log", required=True)
p.add_argument("--min-ram-gib", type=float, default=2.5)
p.add_argument("--floor-ram-gib", type=float, default=1.2, help="kill at once below this")
p.add_argument("--max-swap-growth-gib", type=float, default=2.0)
p.add_argument("--max-edge-c", type=float, default=95)
p.add_argument("--max-hotspot-c", type=float, default=108)
p.add_argument("--max-vram-c", type=float, default=99, help="stop when GPU memory reaches this")
p.add_argument("--warn-vram-c", type=float, default=94, help="log a warning at this GPU memory temperature")
p.add_argument("--min-disk-gib", type=float, default=15)
p.add_argument("--interval", type=float, default=0.5)
a = p.parse_args()

try:  # stay responsive, and be the last thing the kernel kills
    os.nice(-10)
    with open("/proc/self/oom_score_adj", "w") as f:
        f.write("-900")
except OSError as e:
    print("guard: could not raise own priority:", e, flush=True)


def read_int(path):
    try:
        with open(path) as f:
            return int(f.read())
    except (OSError, ValueError):
        return None  # e.g. the GPU is asleep


def meminfo():
    with open("/proc/meminfo") as f:
        m = {k: int(v.split()[0]) * 1024 for k, v in (line.split(":", 1) for line in f)}
    return m["MemAvailable"] / GIB, (m["SwapTotal"] - m["SwapFree"]) / GIB


def systemctl(*args):
    return subprocess.run(["systemctl", *args], capture_output=True, text=True).stdout.strip()


def gpu_resets():
    r = subprocess.run(["dmesg"], capture_output=True, text=True)
    return sum("amdgpu" in x and ("GPU reset begin" in x or "ring" in x and "timeout" in x) for x in r.stdout.splitlines())


hw = next(iter(glob.glob(GPU + "/hwmon/hwmon*")), "")
swap0 = meminfo()[1]
resets0 = gpu_resets()
strikes = {}
warned = False
peak = {"vram_gib": 0.0, "edge_c": 0.0, "hotspot_c": 0.0, "vram_c": 0.0, "power_w": 0.0, "min_ram_gib": 1e9, "swap_growth_gib": 0.0}
log = open(a.log, "a", buffering=1)


def say(event, **kw):
    log.write(json.dumps({"t": time.strftime("%H:%M:%S"), "event": event, **kw}) + "\n")


def stop(reason, hard):
    say("TRIPPED", reason=reason, hard=hard, peak=peak)
    print("guard: stopping", a.unit, "-", reason, flush=True)
    systemctl("kill", "--signal=SIGKILL" if hard else "--signal=SIGTERM", a.unit)
    for _ in range(20):
        if systemctl("is-active", a.unit) not in ("active", "deactivating"):
            break
        time.sleep(0.25)
    else:
        systemctl("kill", "--signal=SIGKILL", a.unit)
    raise SystemExit(3)


say("start", unit=a.unit, limits={k: v for k, v in vars(a).items() if k.startswith(("min", "max", "floor"))})
n = 0
while True:
    ram, swap = meminfo()
    growth = max(0.0, swap - swap0)
    t = [(read_int(f"{hw}/temp{i}_input") or 0) / 1000 for i in (1, 2, 3)]
    vram = (read_int(GPU + "/mem_info_vram_used") or 0) / GIB
    power = (read_int(hw + "/power1_average") or 0) / 1e6
    for k, v in (("vram_gib", vram), ("edge_c", t[0]), ("hotspot_c", t[1]), ("vram_c", t[2]), ("power_w", power), ("swap_growth_gib", growth)):
        peak[k] = round(max(peak[k], v), 2)
    peak["min_ram_gib"] = round(min(peak["min_ram_gib"], ram), 2)

    if ram < a.floor_ram_gib:
        stop(f"RAM floor: {ram:.2f} GiB available", hard=True)
    checks = {
        f"low RAM: {ram:.2f} GiB available": ("ram", ram < a.min_ram_gib),
        f"swapping: grew {growth:.2f} GiB": ("swap", growth > a.max_swap_growth_gib),
        f"GPU {t[0]:.0f}C": ("edge", t[0] > a.max_edge_c),
        f"GPU hotspot {t[1]:.0f}C": ("hot", t[1] > a.max_hotspot_c),
        f"VRAM {t[2]:.0f}C": ("vramt", t[2] >= a.max_vram_c),
    }
    if n % 10 == 0:
        s = os.statvfs("/")
        free = s.f_bavail * s.f_frsize / GIB
        checks[f"disk nearly full: {free:.1f} GiB free"] = ("disk", free < a.min_disk_gib)
        if gpu_resets() > resets0:
            stop("GPU reset or hang in the kernel log", hard=True)
        if systemctl("is-active", a.unit) not in ("active", "activating"):
            say("unit ended", peak=peak)
            break
    if t[2] >= a.warn_vram_c and not warned:
        warned = True
        say("WARNING", reason=f"GPU memory {t[2]:.0f}C, stops at {a.max_vram_c:.0f}C")
        print(f"guard: warning, GPU memory at {t[2]:.0f}C", flush=True)
    for reason, (key, bad) in checks.items():
        strikes[key] = strikes.get(key, 0) + 1 if bad else 0
        if strikes[key] >= 2:
            stop(reason, hard=key == "ram")
    if n % 20 == 0:
        say("ok", ram_gib=round(ram, 1), swap_growth=round(growth, 2), vram_gib=round(vram, 1), temps_c=t, power_w=round(power))
    n += 1
    time.sleep(a.interval)
