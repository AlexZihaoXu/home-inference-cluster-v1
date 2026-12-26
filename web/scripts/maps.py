#!/usr/bin/env python3
"""Makes the two map files that <map> in the chat is drawn from (docs/maps.md): the whole world with less detail, and one area
with its streets. Needs Python 3.9 and nothing else.

  maps.py FOLDER --country XX             a country, by its two letters
  maps.py FOLDER --area FILE.geojson      polygons of your own (EPSG:4326)
  maps.py FOLDER --box W,S,E,N            or a box, in degrees

  --dry-run          only say how large they would be
  --world-zoom N     how far the world goes (9: towns and main roads); each step more is about twice as large
  --detail-zoom N    how far the area goes (14: every street); 15 has every house, and is as large again
  --only world|detail
  --build YYYYMMDD   of this day; else the newest. A week of them is kept there.
  --most GB          stop when both together would be larger (10)
  --leave GB         stop when less would be left on the disk (20)

To renew them, run the same again: new files take the place of the old ones when they are whole, and the app notices by
itself. Streets change slowly, once or twice a year is enough.

What it loads: go-pmtiles from its official release (this version, checked by its sum), parts of a daily build of the Protomaps
basemap, which is made from OpenStreetMap, and for --country the borders from Natural Earth (also checked)."""

import argparse, hashlib, io, json, math, os, platform, re, shutil, subprocess, sys, tarfile, urllib.request
from pathlib import Path

TOOL = "1.31.2"
TOOL_SUMS = {
    "x86_64": ("x86_64", "3ed7dbf4ec2e6dfe5e25b6f70d1ffc932729f93c86db353bf514dd71010a312f"),
    "aarch64": ("arm64", "f8bd47e7ea866863489cad588fbaf2f31f42e5821f7a03f009b3769f05801cb1"),
}
TOOL_URL = "https://github.com/protomaps/go-pmtiles/releases/download/v{v}/go-pmtiles_{v}_Linux_{arch}.tar.gz"
BORDERS = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/f1890d9f152c896d250a77557a5751a93d494776/geojson/ne_10m_admin_0_countries.geojson"
BORDERS_SUM = "239eec57ac17f100a11e2536cffc56752c318b50ae765b0918ff7aab4ce8f255"
BUILDS = "https://build-metadata.protomaps.dev/builds.json"
BUILD = "https://build.protomaps.com/{}"
GB = 1000 ** 3
# A country is taken in squares of this zoom, 5 to 20 km wide, so that what is just behind the border is there too.
SQUARES = 11


def fail(why):
    sys.exit(f"maps: {why}")


def load(url, most, want=None):
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "curl"}), timeout=60) as r:
        data = r.read(most + 1)
    if len(data) > most:
        fail(f"{url} is larger than it should be")
    if want and hashlib.sha256(data).hexdigest() != want:
        fail(f"{url} isn't the file it was: its sum differs")
    return data


def tool(folder):
    """go-pmtiles, loaded once."""
    if platform.system() != "Linux" or platform.machine() not in TOOL_SUMS:
        fail(f"no go-pmtiles for {platform.system()} on {platform.machine()} here")
    arch, want = TOOL_SUMS[platform.machine()]
    file = folder / f"pmtiles-{TOOL}"
    if not file.exists():
        data = load(TOOL_URL.format(v=TOOL, arch=arch), 40_000_000, want)
        with tarfile.open(fileobj=io.BytesIO(data)) as t:
            inside = t.extractfile("pmtiles").read()
        part = folder / ".pmtiles.part"
        part.write_bytes(inside)
        part.chmod(0o755)
        part.rename(file)
    return file


def squares(polygons):
    """The squares that these polygons touch, with a small margin, as rows of (y, first x, last x)."""
    n = 2 ** SQUARES
    rows = {}

    def place(lon, lat):
        lat = max(-85.05, min(85.05, lat))
        return (lon + 180) / 360 * n, (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n

    def add(x, y):
        if 0 <= y < n:
            rows.setdefault(int(y), set()).add(min(n - 1, max(0, int(x))))

    for polygon in polygons:
        rings = [[place(p[0], p[1]) for p in ring] for ring in polygon]
        edges = [(a, b) for ring in rings for a, b in zip(ring, ring[1:] + ring[:1])]
        for (ax, ay), (bx, by) in edges:  # along the border
            steps = max(1, math.ceil(max(abs(bx - ax), abs(by - ay)) * 5))
            for i in range(steps + 1):
                x, y = ax + (bx - ax) * i / steps, ay + (by - ay) * i / steps
                for dx in (-0.25, 0.25):
                    for dy in (-0.25, 0.25):
                        add(x + dx, y + dy)
        ys = [p[1] for ring in rings for p in ring]
        for y in range(max(0, int(min(ys))), min(n - 1, int(max(ys))) + 1):  # and what is inside
            at = sorted(ax + (y + 0.5 - ay) * (bx - ax) / (by - ay) for (ax, ay), (bx, by) in edges if (ay <= y + 0.5) != (by <= y + 0.5))
            for a, b in zip(at[::2], at[1::2]):
                rows.setdefault(y, set()).update(range(max(0, int(a)), min(n - 1, int(b)) + 1))
    out = []
    for y in sorted(rows):
        run = None
        for x in sorted(rows[y]):
            if run and x == run[1] + 1:
                run[1] = x
            else:
                run = [x, x]
                out.append((y, run))
    return [(y, a, b) for y, (a, b) in out]


def as_area(rows):
    """Those squares as GeoJSON, a hair smaller, so that the next ones aren't taken as well."""
    n, hair = 2 ** SQUARES, 1e-4
    lat = lambda y: math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * y / n))))
    boxes = []
    for y, a, b in rows:
        w, e, north, south = a / n * 360 - 180 + hair, (b + 1) / n * 360 - 180 - hair, lat(y) - hair, lat(y + 1) + hair
        boxes.append([[[w, south], [e, south], [e, north], [w, north], [w, south]]])
    return {"type": "Feature", "properties": {}, "geometry": {"type": "MultiPolygon", "coordinates": boxes}}


def polygons_of(country):
    borders = json.loads(load(BORDERS, 20_000_000, BORDERS_SUM))
    found = [f["geometry"] for f in borders["features"] if country in (f["properties"]["ISO_A2_EH"], f["properties"]["ISO_A2"])]
    if not found:
        fail(f"no country with the letters {country}")
    return [p for g in found for p in (g["coordinates"] if g["type"] == "MultiPolygon" else [g["coordinates"]])]


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("folder", type=Path)
    where = ap.add_mutually_exclusive_group()
    where.add_argument("--country")
    where.add_argument("--area", type=Path)
    where.add_argument("--box")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--world-zoom", type=int, default=9)
    ap.add_argument("--detail-zoom", type=int, default=14)
    ap.add_argument("--only", choices=["world", "detail"])
    ap.add_argument("--build")
    ap.add_argument("--most", type=float, default=10)
    ap.add_argument("--leave", type=float, default=20)
    a = ap.parse_args()
    if a.only != "world" and not (a.country or a.area or a.box):
        fail("which area? --country, --area or --box (or --only world)")
    if not 0 <= a.world_zoom < a.detail_zoom <= 15:
        fail("zooms go from 0 to 15, and the area goes further than the world")
    if a.build and not re.fullmatch(r"\d{8}", a.build):
        fail("--build is a day, such as 20260131")
    a.folder.mkdir(parents=True, exist_ok=True)
    pmtiles = tool(a.folder)
    key = f"{a.build}.pmtiles" if a.build else max(b["key"] for b in json.loads(load(BUILDS, 5_000_000)) if re.fullmatch(r"\d{8}\.pmtiles", b["key"]))
    print(f"maps: from the build {key}")

    jobs = []
    if a.only != "detail":
        jobs.append(("world", [f"--maxzoom={a.world_zoom}"]))
    if a.only != "world":
        if a.box:
            if not re.fullmatch(r"-?[\d.]+(,-?[\d.]+){3}", a.box):
                fail("--box is W,S,E,N in degrees")
            area = [f"--bbox={a.box}"]
        else:
            file = a.area
            if a.country:
                rows = squares(polygons_of(a.country.upper()))
                file = a.folder / ".area.geojson"
                file.write_text(json.dumps(as_area(rows)))
            area = [f"--region={file}"]
        # It goes on where the world ends.
        jobs.append(("detail", [*area, f"--minzoom={a.world_zoom + 1}", f"--maxzoom={a.detail_zoom}"]))

    def extract(to, more):
        # With nothing of whoever starts it: no variables, no home folder, and after everything else on this machine.
        cmd = ["nice", "-n", "19", str(pmtiles.resolve()), "extract", BUILD.format(key), str(to), "--download-threads=4", *more]
        r = subprocess.run(cmd, env={"PATH": os.environ["PATH"]}, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        if r.returncode:
            fail(f"go-pmtiles: {r.stdout[-1500:]}")
        return r.stdout

    units = {"B": 1, "kB": 1e3, "MB": 1e6, "GB": 1e9, "TB": 1e12}
    total = 0
    for name, more in jobs:
        said = extract(a.folder / f".{name}.dry", [*more, "--dry-run"])
        size = re.search(r"archive size of ([\d.]+) ?([kMGT]?B)", said)
        if not size:
            fail(f"go-pmtiles said nothing about the size: {said[-1500:]}")
        bytes_ = float(size[1]) * units[size[2]]
        total += bytes_
        print(f"maps: {name}: about {bytes_ / GB:.2f} GB", flush=True)
    free = shutil.disk_usage(a.folder).free
    print(f"maps: together about {total / GB:.2f} GB; {free / GB:.0f} GB are free")
    if a.dry_run:
        return
    if total > a.most * GB:
        fail(f"more than {a.most:g} GB: choose smaller zooms, or --most")
    if free - total < a.leave * GB:
        fail(f"less than {a.leave:g} GB would be left on the disk (--leave)")
    for name, more in jobs:
        part = a.folder / f".{name}.part"
        part.unlink(missing_ok=True)
        extract(part, more)
        r = subprocess.run([str(pmtiles.resolve()), "verify", str(part)], env={"PATH": os.environ["PATH"]}, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        if r.returncode:
            fail(f"{name} isn't whole: {r.stdout[-1500:]}")
        part.chmod(0o644)
        part.rename(a.folder / f"{name}.pmtiles")
        print(f"maps: {name}.pmtiles is there, {(a.folder / f'{name}.pmtiles').stat().st_size / GB:.2f} GB", flush=True)


main()
