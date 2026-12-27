// The town for a point and the point for a town (src/places), from the list in the repository.

import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { findTowns, kmBetween, nameOf, nearestTown } from "../src/places/places.ts";

describe("places", () => {
  test("the nearest town, also across the date line and far out at sea", () => {
    const near = (lat: number, lon: number) => nameOf(nearestTown({ lat, lon }).town);
    expect(near(64.14, -21.94)).toBe("Reykjavík, Capital Region, Iceland");
    expect(near(35.68, 139.76)).toBe("Tokyo, Japan");
    expect(near(48.858, 2.294)).toStartWith("Paris, ");
    expect(near(1.29, 103.85)).toBe("Singapore");
    expect(nearestTown({ lat: -18.0, lon: -179.99 }).km).toBeLessThan(300); // Fiji is on the other side of 180°
    expect(nearestTown({ lat: -48.9, lon: -123.4 }).km).toBeGreaterThan(2000);
    for (const at of [{ lat: 90, lon: 0 }, { lat: -90, lon: 180 }, { lat: 0, lon: -180 }]) expect(nearestTown(at).town.name).toBeTruthy();
  });
  test("by name: the largest first, without accents, and with its region or country", () => {
    expect(nameOf(findTowns("reykjavik")[0]!)).toBe("Reykjavík, Capital Region, Iceland");
    const s = findTowns("Springfield, Illinois")[0]!;
    expect(nameOf(s)).toBe("Springfield, Illinois, United States");
    expect(kmBetween(s, { lat: 39.8, lon: -89.64 })).toBeLessThan(10);
    expect(findTowns("Springfield", 3)).toHaveLength(3);
    expect(nameOf(findTowns("paris")[0]!)).toContain("France");
    expect(nameOf(findTowns("Paris, Texas")[0]!)).toBe("Paris, Texas, United States");
    // GeoNames marks a double in its name.
    expect(findTowns("Redford", 9).map((t) => t.name)).toEqual(["Redford"]);
    for (const q of ["", " , ", "qqqqzzz"]) expect(findTowns(q)).toEqual([]);
  });
  test("the list has only names: no addresses, notes or odd signs", async () => {
    const text = Bun.zstdDecompressSync(await Bun.file(join(import.meta.dir, "../src/places/towns.txt.zst")).bytes()).toString();
    const names = text.split("\n").slice(1).map((l) => l.split("\t")[0]!);
    expect(names.length).toBeGreaterThan(64_000);
    expect(names.filter((n) => /https?|www\.|@|duplicate|[[\]{}<>_\\]|\( | $|^$/i.test(n) || n.length > 100)).toEqual([]);
  });
});
