// The list of places made from map files (src/places/make-index.ts), looking things up in it, and the tool. With two small made-up
// files: a few streets and buildings in Reykjavík and Akureyri in the detailed one, and some things far from there in the other.

import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { copyFileSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { systemPrompt } from "../src/llm.ts";
import { Maps } from "../src/maps/maps.ts";
import { TileFile, tileAt, tileId } from "../src/maps/tile-file.ts";
import { Addresses, sameStreet, SERVICES } from "../src/places/addresses.ts";
import { PlaceFinder } from "../src/places/find.ts";
import { INDEX_FILE } from "../src/places/index-file.ts";
import { makeIndex } from "../src/places/make-index.ts";
import { kmBetween, type Town } from "../src/places/places.ts";
import { makePlaceTool, PLACE_LIMITS, PLACE_TOOL } from "../src/places/tool.ts";
import { wordsIn } from "../src/places/words.ts";
import { madeMap, tileOf } from "./made-map.ts";

type Thing = { layer: string; line: Array<[number, number]>; tags: Record<string, string | number> };
const MARGIN = 0.05;
/** A map file with these things, each in every tile that it touches, and in the margin of those beside them. */
function fileOf(path: string, z: number, things: Thing[]) {
  const tiles = new Map<string, Parameters<typeof tileOf>[0]>();
  for (const { layer, line, tags } of things) {
    const p = line.map(([lat, lon]) => [((lon + 180) / 360) * 2 ** z, ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * 2 ** z] as const);
    const [xs, ys] = [p.map((q) => q[0]), p.map((q) => q[1])];
    for (let x = Math.floor(Math.min(...xs) - MARGIN); x <= Math.floor(Math.max(...xs) + MARGIN); x++) {
      for (let y = Math.floor(Math.min(...ys) - MARGIN); y <= Math.floor(Math.max(...ys) + MARGIN); y++) {
        (tiles.get(`${x} ${y}`) ?? tiles.set(`${x} ${y}`, []).get(`${x} ${y}`)!).push({ layer, tags, at: p.map(([a, b]) => [a - x, b - y]) });
      }
    }
  }
  madeMap(path, [...tiles].map(([k, t]) => ({ z, x: Number(k.split(" ")[0]), y: Number(k.split(" ")[1]), name: "", tile: tileOf(t) })), { min: z, max: z, leaf: 3 });
}
const street = (name: string, line: Thing["line"], detail = "residential"): Thing => ({ layer: "roads", line, tags: { name, kind: "minor_road", kind_detail: detail } });
const poi = (name: string, lat: number, lon: number, kind: string, more = {}): Thing => ({ layer: "pois", line: [[lat, lon]], tags: { name, kind, min_zoom: 14, ...more } });

/** Just inside of a tile of zoom 13, so that the one beside it has it in its margin. */
const EDGE = (Math.ceil(((-21.93 + 180) / 360) * 2 ** 13) / 2 ** 13) * 360 - 180 + 0.0005;
const DETAIL: Thing[] = [
  street("Laugavegur", [[64.146, -21.93], [64.142, -21.86]]),
  street("Laugavegur", [[65.682, -18.09], [65.681, -18.08]]),
  street("Skólavörðustígur", [[64.146, -21.93], [64.142, -21.927]]),
  street("Hafnarstræti North", [[65.678, -18.09], [65.674, -18.088]]),
  { layer: "roads", line: [[64.14, -21.9], [64.139, -21.89]], tags: { name: "Laugavegur", kind: "path", kind_detail: "sidewalk" } },
  poi("Hallgrímskirkja", 64.1417, EDGE, "place_of_worship", { "name:en": "Hallgrimur Church" }),
  poi("Borgarbókasafn", 64.149, -21.94, "library"), poi("Second Library", 64.13, -21.9, "library"), poi("Amtsbókasafnið", 65.683, -18.093, "library"),
  poi("Klambratún", 64.1378, -21.915, "park"), poi("Klambratún", 64.139, -21.913, "park"),
  poi("Old Harbour Museum", 64.152, -21.95, "museum"), poi("South Kollur", 64.147, -21.94, "park"), poi("Kollur Island", 64.16, -21.9, "park"),
  { layer: "water", line: [[64.1, -21.8], [64.09, -21.7], [64.08, -21.6]], tags: { name: "Elliðaá", kind: "river" } },
  { layer: "places", line: [[64.02, -21.4]], tags: { name: "Smallham", kind: "locality", kind_detail: "village", population: 400 } },
  { layer: "places", line: [[64.148, -21.96]], tags: { name: "Vesturbær", kind: "neighbourhood", kind_detail: "suburb" } },
  street("Main Street", [[64.021, -21.401], [64.02, -21.395]]),
];
const WORLD: Thing[] = [
  { layer: "places", line: [[48.137, 11.575]], tags: { name: "München", kind: "locality", kind_detail: "city", population: 1500000, "name:en": "Munich", "name:ja": "ミュンヘン" } },
  { layer: "water", line: [[46.45, 6.55]], tags: { name: "Lac Léman", kind: "water", kind_detail: "lake", "name:en": "Lake Geneva" } },
  { layer: "water", line: [[42.7, -73.9]], tags: { name: "Mirror Lake", kind: "water", kind_detail: "lake" } },
  { layer: "water", line: [[-3, -60], [-2.5, -57], [-2, -54]], tags: { name: "Rio Amazonas", kind: "river" } },
];
const TOWNS: Town[] = [
  { name: "Reykjavík", region: "Capital Region", country: "Iceland", lat: 64.146, lon: -21.942, people: 120_000 },
  { name: "Akureyri", region: "Northeast", country: "Iceland", lat: 65.6835, lon: -18.0878, people: 17_000 },
  { name: "Springfield", region: "Illinois", country: "United States", lat: 39.8, lon: -89.644, people: 120_000 },
  { name: "Springfield", region: "Missouri", country: "United States", lat: 37.208, lon: -93.292, people: 170_000 },
  { name: "Smallham", region: "Texas", country: "United States", lat: 31.76, lon: -95.63, people: 18_000 },
  { name: "New York", region: "New York", country: "United States", lat: 40.714, lon: -74.006, people: 8_800_000 },
  { name: "Albany", region: "New York", country: "United States", lat: 42.653, lon: -73.756, people: 97_000 },
  { name: "Biel/Bienne", region: "Bern", country: "Switzerland", lat: 47.137, lon: 7.246, people: 55_000 },
  { name: "Munich", region: "Bavaria", country: "Germany", lat: 48.137, lon: 11.575, people: 1_500_000 },
];

let dir = "", counts: Record<string, number> = {}, finder: PlaceFinder;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "web-places-"));
  fileOf(join(dir, "detail.pmtiles"), 13, DETAIL);
  fileOf(join(dir, "world.pmtiles"), 6, WORLD);
  const log = spyOn(console, "log").mockImplementation(() => {});
  counts = await makeIndex(dir, undefined, TOWNS);
  log.mockRestore();
  finder = new PlaceFinder(dir);
});
afterAll(() => {
  finder?.close();
  rmSync(dir, { recursive: true, force: true });
});
const first = (q: string, near?: string) => {
  const a = finder.find(q, near);
  return a.found[0] ? `${a.found[0].name}, ${a.found[0].where} (${a.found[0].kind})` : "";
};

describe("the list of places", () => {
  test("which tile a number is, and all tiles of a zoom", async () => {
    for (const [z, x, y] of [[0, 0, 0], [1, 1, 0], [5, 17, 30], [13, 3596, 2190], [14, 16383, 0]] as const) expect(tileAt(z, tileId(z, x, y))).toEqual({ x, y });
    const f = new TileFile(join(dir, "detail.pmtiles"));
    const seen = [];
    for await (const t of f.each(13)) seen.push(await f.find(13, t.x, t.y).then((p) => p!.at === t.at));
    expect(seen.length).toBeGreaterThan(20);
    expect(seen.every(Boolean)).toBe(true);
    for await (const _ of f.each(12)) throw new Error("there is none of zoom 12");
    f.close();
  });

  test("each thing is there once, however many tiles it's in", () => {
    // 9 streets and buildings and so on more than once in the tiles, towns twice in the sources.
    expect(counts["detail pieces"]!).toBeGreaterThan(DETAIL.length);
    const all = finder.find("Laugavegur");
    expect(all.found.map((f) => f.where)).toEqual(["Reykjavík, Capital Region, Iceland", "Akureyri, Northeast, Iceland"]);
    for (const q of ["Hallgrímskirkja", "Klambratún", "Elliðaá", "Rio Amazonas", "Munich"]) expect(finder.find(q).found, q).toHaveLength(1);
  });

  test("the point of a street is on it", () => {
    const [f] = finder.find("Laugavegur, Reykjavík").found;
    // On the line from one end to the other, not at an end.
    const t = (f!.lon + 21.93) / 0.07;
    expect(t).toBeGreaterThan(0.2);
    expect(t).toBeLessThan(0.8);
    expect(Math.abs(f!.lat - (64.146 - 0.004 * t))).toBeLessThan(0.0002);
    expect(finder.find("Hallgrímskirkja").found[0]!.lon).toBeCloseTo(EDGE, 3);
  });

  test("nothing is left beside it, and it's read again when there is a new one", async () => {
    const other = mkdtempSync(join(tmpdir(), "web-places-new-"));
    let now = 0;
    const f = new PlaceFinder(other, () => now);
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect([f.streets, f.find("Laugavegur").sure]).toEqual(["", "none"]);
      copyFileSync(join(dir, INDEX_FILE), join(other, "new"));
      renameSync(join(other, "new"), join(other, INDEX_FILE));
      now += 31_000;
      expect(f.streets).toBe("Iceland");
      expect(f.find("Laugavegur, Akureyri").sure).toBe("one");
      writeFileSync(join(other, INDEX_FILE), "nothing of the kind");
      now += 31_000;
      expect(f.find("Laugavegur").sure).toBe("none");
      expect(f.find("Reykjavik").found[0]!.name).toBe("Reykjavík"); // from the list of towns
      expect(warn.mock.calls.join()).toContain("places.sqlite can't be used");
    } finally {
      f.close();
      warn.mockRestore();
      rmSync(other, { recursive: true, force: true });
    }
    expect([...new Bun.Glob("*").scanSync({ cwd: dir, dot: true })].sort()).toEqual(["detail.pmtiles", INDEX_FILE, "world.pmtiles"]);
  });
});

describe("words", () => {
  test("one spelling for what is written in several ways", () => {
    const same = (a: string, b: string) => expect(wordsIn(a), a).toEqual(wordsIn(b));
    same("King Street West", "king st. w");
    same("St. John St", "Saint John Street");
    same("The Art Gallery of Iceland", "Art Gallery, Iceland");
    same("Musée d’Orsay", "museum orsay");
    same("Straße", "street");
    expect(wordsIn("The The")).toEqual(["the"]);
    expect(wordsIn("東京")).toEqual(["東京"]);
    expect(wordsIn("!?")).toEqual([]);
  });
});

describe("looking up", () => {
  test("with its town, with other spellings, without the comma, and by another name", () => {
    expect(first("Laugavegur, Akureyri")).toBe("Laugavegur, Akureyri, Northeast, Iceland (street)");
    expect(first("laugavegur akureyri")).toBe("Laugavegur, Akureyri, Northeast, Iceland (street)");
    expect(first("Laugavegur, Northeast, Iceland")).toBe("Laugavegur, Akureyri, Northeast, Iceland (street)");
    expect(first("Skolavordustigur")).toStartWith("Skólavörðustígur, Reykjavík");
    expect(first("Hallgrimur Church, Reykjavik")).toBe("Hallgrímskirkja, Reykjavík, Capital Region, Iceland (place of worship)");
    expect(first("Lake Geneva")).toStartWith("Lac Léman");
    expect(first("ミュンヘン")).toContain("Bavaria, Germany (city)");
    expect(first("Bienne")).toBe("Biel/Bienne, Bern, Switzerland (town)".replace("Biel/Bienne", "Bienne"));
    expect(first("Main Street, Smallham")).toStartWith("Main Street, Smallham, Capital Region");
  });

  test("a house number, a missing side of the street, and what is left when words are too many", () => {
    const a = finder.find("120 Laugavegur, Reykjavík");
    expect([a.sure, a.found[0]!.name]).toEqual(["one", "Laugavegur"]);
    expect(a.notes.join()).toContain("no house numbers");
    expect(finder.find("Hafnarstræti, Akureyri")).toMatchObject({ sure: "one", found: [{ name: "Hafnarstræti North" }] });
    expect(finder.find("Old Harbour Museum Building, Reykjavík")).toMatchObject({ sure: "weak", found: [{ name: "Old Harbour Museum" }] });
    // The one with more of the words goes first.
    expect(finder.find("Kollur Island Public Market, Reykjavík")).toMatchObject({ sure: "weak", found: [{ name: "Kollur Island" }] });
  });

  test("several of a name are said, the largest first, unless the region says which", () => {
    const a = finder.find("Springfield");
    expect([a.sure, a.found.map((f) => f.where)]).toEqual(["several", ["Missouri, United States", "Illinois, United States"]]);
    expect(finder.find("Springfield, IL, USA")).toMatchObject({ sure: "one", found: [{ where: "Illinois, United States" }] });
  });

  test("what isn't there isn't guessed, and the answer says why", () => {
    for (const q of ["Eiffel Tower, Munich", "Laugavegur, Springfield, Illinois", "Nowhere Street, Reykjavík", "Borgarbókasafn Tower Seven, Reykjavík"]) expect(finder.find(q), q).toMatchObject({ sure: "none", found: [] });
    expect(finder.find("Eiffel Tower, Munich").notes.join()).toContain("Outside Iceland");
    expect(finder.find("Nowhere Street, Reykjavík").notes.join()).toContain("not every");
    // One by that name elsewhere: said to be a weak match.
    expect(finder.find("Hallgrímskirkja, Akureyri").sure).toBe("elsewhere");
    // In the smaller town of that name, because of the larger one only the name is known.
    const a = finder.find("Main Street, Smallham");
    expect([a.sure, a.notes.at(-1)]).toEqual(["one", "That is in Smallham, Capital Region, Iceland, not in Smallham, Texas, United States. If the larger one was meant, this isn't it."]);
    expect(finder.find("Main Street, Smallham, Iceland").sure).toBe("one");
    // In the state, because the data doesn't have it in the city that is called the same. A town in the state needs no such note.
    expect(finder.find("Mirror Lake, New York")).toMatchObject({ sure: "one", found: [{ name: "Mirror Lake" }], notes: ["That is somewhere in the region New York, not in the city New York, United States. If the one in the city was meant, this isn't it."] });
    expect(finder.find("Albany, New York")).toMatchObject({ sure: "one", found: [{ name: "Albany" }], notes: [] });
  });

  test("near something: how far, and what is closest goes first", () => {
    const a = finder.find("Laugavegur", "Akureyri");
    expect(a.found[0]!.where).toStartWith("Akureyri");
    expect(a.found[0]!.km!).toBeLessThan(2);
    expect(finder.find("Laugavegur", "[64.146, -21.94]").found[0]!.where).toStartWith("Reykjavík");
    const b = finder.find("Akureyri", "Reykjavík").found[0]!;
    expect(b.km).toBeCloseTo(kmBetween({ lat: 65.6835, lon: -18.0878 }, { lat: 64.146, lon: -21.942 }), 0);
  });

  test("a kind of place gives the nearest ones", () => {
    for (const [q, near] of [["library, Reykjavík"], ["libraries near Reykjavík"], ["library", "64.149, -21.94"]] as const) {
      const a = finder.find(q!, near);
      expect(a.found.map((f) => f.name), q).toEqual(["Borgarbókasafn", "Second Library"]);
      expect(a.notes.join()).toContain("doesn't have all");
    }
    expect(finder.find("church, Vesturbær").found.map((f) => f.name)).toEqual(["Hallgrímskirkja"]);
    expect(finder.find("church, Smallham").notes.join()).toContain("not in Smallham, Texas");
    expect(finder.find("library").notes.join()).toContain("near what");
    expect(finder.find("library, Munich")).toMatchObject({ sure: "none", found: [] });
  });

  test("odd input is looked for like any other", () => {
    for (const q of ["", ",", "  ,x", '"', "a\" OR \"b", "name:*", "NEAR(a b)", "x'; DROP TABLE place; --", "-", "AND", "%", "Laugavegur*", "\u0000", "a".repeat(5000), "🙂", "12", "64.1, -21.9"]) expect(finder.find(q, q).found.length, q.slice(0, 40)).toBeLessThan(6);
    expect(finder.find("Laugavegur, Akureyri").sure).toBe("one");
  });

  test("without the list there are still the towns", () => {
    const f = new PlaceFinder(null);
    expect(f.streets).toBe("");
    expect(f.find("Akureyri", "Reykjavík, Iceland").found[0]!.km!).toBeGreaterThan(200);
    expect(f.find("Springfield, IL")).toMatchObject({ sure: "one", found: [{ where: "Illinois, United States" }] });
    expect(f.find("Albany, New York").found[0]).toMatchObject({ where: "New York, United States" }); // the state, not near the city
    expect(f.find("Laugavegur, Reykjavík")).toMatchObject({ sure: "none", notes: [expect.stringContaining("only knows towns")] });
  });
});

describe("the tool", () => {
  const run = async (f: PlaceFinder, params: unknown, addresses: Addresses | null = null) => {
    const r = await makePlaceTool(f, addresses).execute("1", params as never);
    return { text: (r.content[0] as { text: string }).text, view: (r.details as any).view, error: (r as { isError?: boolean }).isError === true };
  };

  test("several places in one call, as the model and the person see them", async () => {
    const { text, view } = await run(finder, { places: ["Hallgrímskirkja, Reykjavík", "Laugavegur, Reykjavík", "Atlantis"], near: "Reykjavík" });
    expect(text).toContain("in a straight line"); // and no guess of the way by road
    expect(text).toMatch(/"Hallgrímskirkja, Reykjavík":\n\[64\.141\d\d, -21\.\d{5}\] Hallgrímskirkja \(place of worship, Reykjavík, Capital Region, Iceland\), \d/);
    expect(text).toContain('"Atlantis": not found.');
    expect(text).toContain("don't guess");
    expect(view.places.map((p: any) => [p.asked, p.found.length])).toEqual([["Hallgrímskirkja, Reykjavík", 1], ["Laugavegur, Reykjavík", 1], ["Atlantis", 0]]);
    expect(view.places[0].found[0]).toMatchObject({ name: "Hallgrímskirkja", about: "place of worship, Reykjavík, Capital Region, Iceland" });
    expect((await run(finder, { places: ["Akureyri"] })).text).not.toContain("don't guess");
  });

  test("what is outside the area with streets is said once, however many they are", async () => {
    const { text, view } = await run(finder, { places: ["1 Main Street, Springfield, Illinois", "Eiffel Tower, Munich", "Akureyri"] });
    expect(text).toContain('Not found: "1 Main Street, Springfield, Illinois", "Eiffel Tower, Munich". Outside Iceland');
    expect(text.match(/Outside Iceland/g)).toHaveLength(1);
    expect(text).not.toContain("don't guess"); // that is for those that could be there
    expect(view.known).toBe("Iceland");
    expect((await run(finder, { places: ["Atlantis"] })).view.known).toBeUndefined();
  });

  /** An address service with one address, and what it was asked. */
  const service = (status = 200) => {
    const asked: string[] = [];
    const fetch = (async (url: string) => {
      const address = new URL(url).searchParams.get("address")!;
      asked.push(address);
      const matches = address.startsWith("1000 Lake") ? [{ matchedAddress: "1000 S LAKE AVE, SPRINGFIELD, IL, 62701", coordinates: { x: -89.6, y: 39.7 } }]
        : address.startsWith("1001 Lake") ? [{ matchedAddress: "1001 LAKE AVE, SPRINGFIELD, IL, 62701", coordinates: { x: -89.7, y: 39.9 } }]
        : address.startsWith("7 Elm") || address.startsWith("6 Elm") ? [{ matchedAddress: `${address[0]} OLD ELM RD, SPRINGFIELD, IL, 62701`, coordinates: { x: -89.6, y: 39.7 } }]
        : address.startsWith("120 ") ? [{ matchedAddress: "120 NW 5TH ST, SPRINGFIELD, IL, 62701", coordinates: { x: -89.65, y: 39.8 } }] : [];
      return status === 200 ? Response.json({ result: { addressMatches: matches } }) : new Response("", { status });
    }) as unknown as typeof globalThis.fetch;
    return { asked, addresses: new Addresses({ fetch }) };
  };

  test("an address of a country with an address service is asked for there, and nothing else is", async () => {
    const { asked, addresses } = service();
    const { text, view } = await run(finder, { places: ["120 NW 5th St, Springfield, Illinois", "999 Oak Ave, Springfield, IL", "Springfield, Illinois", "Eiffel Tower, Munich", "12 Laugavegur, Reykjavík", "120 Main St"], near: "Springfield, Illinois" }, addresses);
    expect(asked.sort()).toEqual(["120 NW 5th St, Springfield, Illinois", "998 Oak Ave, Springfield, IL", "999 Oak Ave, Springfield, IL"]);
    expect(text).toMatch(/\[39\.80000, -89\.65000\] 120 NW 5th St \(address, Springfield, IL 62701\), \S+ k?m away/);
    expect(text).toContain("along its block");
    expect(text).toContain("The US Census Bureau doesn't know that address");
    expect(text).toContain('Not found: "Eiffel Tower, Munich". Outside Iceland');
    expect(view.places[0]).toMatchObject({ asked: "120 NW 5th St, Springfield, Illinois", found: [{ name: "120 NW 5th St", about: "address, Springfield, IL 62701" }] });
    expect(view.from).toEqual(["US Census Bureau"]);
  });

  test("a similar street isn't taken for the one that was asked for", async () => {
    const { text, view } = await run(finder, { places: ["1000 Lake Ave, Springfield, IL", "7 Elm Rd, Springfield, IL"] }, service().addresses);
    // Only the other side of the street is known: that one, not South Lake Avenue.
    expect(text).toMatch(/\[39\.90000, -89\.70000\] 1001 Lake Ave .*\nThat is the number on the other side/);
    expect(text).not.toContain("1000 S Lake");
    expect(text).toMatch(/Nothing is called exactly that.*7 Old Elm Rd/);
    expect(view.places.map((p: any) => [p.found[0].name, p.weak])).toEqual([["1001 Lake Ave", true], ["7 Old Elm Rd", true]]);
    for (const [asked, found, several] of [["450 Hayes Street", "450 Hayes St"], ["350 Fifth Avenue", "350 5th Ave"], ["826 Valencia", "826 Valencia St"], ["450 Hayes St Apt 3", "450 Hayes St"], ["12 Oak St #4b", "12 Oak St"], ["100 Main St", "100 N Main St", true]] as const) expect(sameStreet(asked, found, several), asked).toBe(true);
    for (const [asked, found] of [["1000 Van Ness Ave", "1000 S Van Ness Ave"], ["12 Oak St", "14 Oak St"], ["12 Oak St", "12 Oak Ave"]] as const) expect(sameStreet(asked, found), asked).toBe(false);
  });

  test("near an address, and an address service that doesn't answer", async () => {
    const near = await run(finder, { places: ["Springfield, Illinois"], near: "120 NW 5th St, Springfield, IL" }, service().addresses);
    expect(near.view.places[0].found[0].km).toBeLessThan(10);
    const down = service(503), r = await run(finder, { places: ["120 NW 5th St, Springfield, IL", "Akureyri"] }, down.addresses);
    expect(r.text).toContain("didn't answer");
    expect([r.error, r.view.places.map((p: any) => p.found.length), r.view.from]).toEqual([false, [0, 1], undefined]);
  });

  test("every address service has its country in the list, and refuses replies of another form", () => {
    for (const s of SERVICES) {
      expect(finder.parts(`1 Main Street, Somewhere, ${s.country}`).country).toBe(s.country);
      expect(new URL(s.url("1 Main Street, Somewhere")).protocol).toBe("https:");
      for (const bad of [null, {}, [], "x", { result: {} }]) expect(() => s.parse(bad)).toThrow();
    }
    expect(makePlaceTool(finder, new Addresses()).description).toContain("addresses with house number, street and town in the United States");
    expect(makePlaceTool(finder).description).not.toContain("house number");
  });

  test("says what it knows, and refuses what it can't do", async () => {
    expect(makePlaceTool(finder).description).toContain("only in Iceland");
    expect(makePlaceTool(new PlaceFinder(null)).description).toContain("no streets");
    for (const p of [{}, { places: [] }, { places: [" "] }, { places: Array.from({ length: PLACE_LIMITS.places + 1 }, (_, i) => `p${i}`) }]) expect((await run(finder, p)).error).toBe(true);
    expect((await run(finder, { places: "Akureyri" })).view.places).toHaveLength(1); // not a list, but clear
  });

  test("what was looked up is in no log and no error", async () => {
    const logs = (["log", "warn", "error", "info"] as const).map((k) => spyOn(console, k).mockImplementation(() => {}));
    const broken = new PlaceFinder(dir);
    broken.find = () => {
      throw new Error("Hallgrímskirkja: disk I/O error");
    };
    const { text, error } = await run(broken, { places: ["Hallgrímskirkja"] });
    await run(finder, { places: ["Hallgrímskirkja", "Atlantis"] });
    const said = logs.flatMap((l) => l.mock.calls).join();
    logs.forEach((l) => l.mockRestore());
    expect(error).toBe(true);
    expect(text + said).not.toMatch(/Hallgr|Atlantis/);
  });

  test("a map's coordinates come from it, when the request has it", () => {
    const map = (names: string[]) => systemPrompt(false, true, false, names, true);
    expect(map([PLACE_TOOL])).toContain("coordinate from find_place");
    expect(map([])).not.toContain("find_place");
    expect(new Maps(dir).places.streets).toBe("Iceland");
  });
});
