import { describe, expect, test } from "bun:test";
import { coerce, toneOf } from "../catalog";
import { Run, type Value } from "../expr";
import { parseAnswer } from "../parse";
import { toMarkdown } from "../resolve";
import { WidgetState } from "../state";
import { labelBox, placeLabels } from "./labels";
import { boundsOf, fit, hold, inSight, lonOf, minZoom, place, scaleOf, unrolled, xOf, xy, yOf } from "./mercator";
import { contentOf, isEmpty, readMarkers, readPoint, readWay, type MapContent, type Point } from "./places";
import { landOf, styleOf } from "./style";
import { Tiles } from "./tiles";

const val = (x: unknown) => x as Value;
const markers = (x: unknown) => readMarkers(val(x), new Run(), toneOf);
const of = (points: Point[], more: Partial<MapContent> = {}): MapContent => ({ markers: points.map((at) => ({ at, label: "", tone: null })), ways: [], circles: [], center: null, zoom: null, problem: "", ...more });

describe("reading places", () => {
  test("a point in the many ways it's written", () => {
    const paris: Point = [48.858, 2.294];
    for (const v of [[48.858, 2.294], ["48.858", "2.294"], { lat: 48.858, lon: 2.294 }, { latitude: "48.858", lng: 2.294 }, { at: [48.858, 2.294] }, { type: "Point", coordinates: [2.294, 48.858] }, "48.858, 2.294", "48.858° N, 2.294° E", "2.294E, 48.858N"]) expect(readPoint(val(v))).toEqual(paris);
    expect(readPoint("33.8568° S, 151.2153° E")).toEqual([-33.8568, 151.2153]);
    expect(readPoint("−33.8568, 151.2153")).toEqual([-33.8568, 151.2153]);
    const [lat, lon] = readPoint(`48°51'29"N, 2°17'40"E`)!;
    expect([lat.toFixed(4), lon.toFixed(4)]).toEqual(["48.8581", "2.2944"]);
  });
  test("what isn't one is none", () => {
    for (const v of [null, 5, "Paris", [48.858], ["a", "b"], [NaN, 1], [95, 200], { lat: 48 }, {}, { at: { at: { at: { at: [1, 2] } } } }, "48N, 51N"]) expect(readPoint(val(v))).toBeNull();
  });
  test("longitude first is noticed where a latitude can't be that large", () => {
    expect(markers([[151.2153, -33.8568], [144.96, -37.81]]).list.map((m) => m.at)).toEqual([[-33.8568, 151.2153], [-37.81, 144.96]]);
  });
  test("markers keep their label and tone, and what can't be placed is named", () => {
    const m = markers([{ at: [48.858, 2.294], label: "Eiffel Tower", tone: "good" }, { name: "Atlantis", at: "somewhere" }, { lat: 48.861, lon: 2.336, title: "Louvre", color: "red" }]);
    expect(m.list).toEqual([{ at: [48.858, 2.294], label: "Eiffel Tower", tone: "good" }, { at: [48.861, 2.336], label: "Louvre", tone: "bad" }]);
    expect(contentOf({ markers: m }).problem).toBe("Not on the map: Atlantis.");
    expect(markers({ Louvre: [48.861, 2.336] }).list[0]).toMatchObject({ label: "Louvre" });
    expect(contentOf({ markers: markers([{ label: "x" }]) })).toMatchObject({ markers: [], problem: "This map has no place that can be shown." });
    expect(isEmpty(contentOf({}))).toBe(true);
  });
  test("a line through the markers, or its own", () => {
    const m = markers([[48.858, 2.294], [48.861, 2.336]]);
    expect(contentOf({ markers: m, line: readWay(true, new Run()) }).ways).toEqual([[[48.858, 2.294], [48.861, 2.336]]]);
    expect(readWay(val([[1, 2], [3, 4]]), new Run())).toEqual({ ways: [[[1, 2], [3, 4]]], bad: [] });
    expect(readWay(val([[[1, 2], [3, 4]], [[5, 6], [7, 8]]]), new Run())).toMatchObject({ ways: [[[1, 2], [3, 4]], [[5, 6], [7, 8]]] });
    expect(readWay("false", new Run())).toBeUndefined();
    expect(readWay(val([[1, 2]]), new Run())).toMatchObject({ ways: [] });
  });
  test("circles in km or metres, never without a size", () => {
    const c = coerce("circles", val([{ at: [1, 2], km: 2 }, { center: { lat: 1, lng: 2 }, radius: "3" }, { at: [1, 2], m: 500 }, { at: [1, 2], label: "Zone", km: -1 }]), new Run()) as { list: Array<{ km: number }>; bad: string[] };
    expect(c.list.map((x) => x.km)).toEqual([2, 3, 0.5]);
    expect(c.bad).toEqual(["Zone"]);
  });
  test("in an answer: inputs change it, and copying lists the places", () => {
    const text = `<widget>\n<choice name="day" options={["One","Two"]} value="One"/>\n<map caption="Walk" markers={day === "One" ? [{at: [48.858, 2.294], label: "Eiffel Tower"}] : [{at: [48.861, 2.336], label: "Louvre"}]} line/>\n</widget>`;
    const seg = parseAnswer(text, true);
    const w = seg.find((s) => s.kind === "widget")!;
    expect(w.kind === "widget" && w.problems).toEqual([]);
    const state = new WidgetState("m", null);
    expect(toMarkdown(seg, state)).toContain("**Walk**\n\n- Eiffel Tower (48.858, 2.294)");
    state.set("day", "Two");
    expect(toMarkdown(seg, state)).toContain("- Louvre (48.861, 2.336)");
  });
});

describe("where things are", () => {
  const size = { w: 700, h: 380 };
  test("the corners of the world, and back", () => {
    expect([xOf(-180), xOf(180), yOf(0)]).toEqual([0, 1, 0.5]);
    expect(yOf(85.0511)).toBeCloseTo(0, 4);
    expect(lonOf(xOf(-73.5))).toBeCloseTo(-73.5, 9);
  });
  test("everything has room", () => {
    const c = of([[48.858, 2.294], [48.861, 2.336], [48.886, 2.343]]);
    const v = fit(c, size, 44);
    for (const m of c.markers) {
      const [x, y] = place(xy(m.at), v, size);
      expect(x).toBeGreaterThanOrEqual(43.9);
      expect(x).toBeLessThanOrEqual(size.w - 43.9);
      expect(y).toBeGreaterThanOrEqual(43.9);
      expect(y).toBeLessThanOrEqual(size.h - 43.9);
    }
    expect(inSight(c, v, size)).toBe(true);
    expect(inSight(c, { ...v, zoom: v.zoom + 4 }, size)).toBe(false);
  });
  test("the short way around: Fiji and Samoa are close", () => {
    const c = of([[-18.14, 178.44], [-13.83, -171.76]]);
    const b = boundsOf(c)!;
    expect(b.x1 - b.x0).toBeLessThan(0.04);
    expect(fit(c, size, 44).zoom).toBeGreaterThan(4);
    expect(inSight(c, fit(c, size, 44), size)).toBe(true);
    const [a, z] = unrolled([[-18.14, 178.44], [-13.83, -171.76]], 0.99);
    expect(z![0] - a![0]).toBeCloseTo(b.x1 - b.x0, 9);
  });
  test("one place, a circle, a centre and a zoom of its own, nothing", () => {
    expect(fit(of([[48.858, 2.294]]), size, 44).zoom).toBe(13);
    const circle = of([], { circles: [{ at: [60, 10], km: 5, label: "", tone: null }] });
    const v = fit(circle, size, 44);
    // 10 km across, at 60° twice as large as at the equator.
    expect((10 / 40_075 / 0.5) * scaleOf(v.zoom)).toBeCloseTo(size.h - 88, 0);
    expect(fit(of([[48.858, 2.294]], { zoom: 10 }), size, 44).zoom).toBe(9);
    const off = fit(of([[48.858, 2.294]], { center: [48.9, 2.4] }), size, 44);
    expect(off.x).toBeCloseTo(xOf(2.4), 9);
    expect(inSight(of([[48.858, 2.294]]), off, size)).toBe(true);
  });
  test("the world fills the box, never less", () => {
    const v = fit(of([[70, -170], [-50, 170], [0, 0]]), size, 44);
    expect(v.zoom).toBe(minZoom(size));
    expect(scaleOf(v.zoom)).toBeCloseTo(700, 6);
    expect(hold({ x: 1.25, y: 0, zoom: 1 }, size)).toMatchObject({ x: 0.25, y: 380 / 2 / 1024 });
  });
});

describe("labels", () => {
  test("don't cover each other or leave the box; one without room is hidden", () => {
    const size = { w: 300, h: 200 };
    const spots = [{ x: 100, y: 100, w: 60 }, { x: 125, y: 100, w: 60 }, { x: 290, y: 50, w: 60 }, ...Array.from({ length: 12 }, () => ({ x: 104, y: 102, w: 60 }))];
    const sides = placeLabels(spots, size);
    expect(sides.slice(0, 3)).toEqual(["left", "right", "left"]);
    expect(sides).toContain(null);
    const boxes = sides.flatMap((s, i) => (s ? [labelBox(spots[i]!, s)] : []));
    boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) => expect(a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0).toBe(false)));
    // One that has room where it is stays there.
    expect(placeLabels([{ x: 150, y: 100, w: 60 }], size, [], ["below"])).toEqual(["below"]);
  });
});

describe("tiles", () => {
  const set = { id: "s", zoom: 14, world: 9 };
  const tile = new Uint8Array([1, 2, 3]).buffer;
  test("each is loaded once, and handed out as a copy", async () => {
    const asked: string[] = [];
    const t = new Tiles(set, (async (u: string) => (asked.push(u), new Response(tile))) as never);
    const a = (await t.get(3, 1, 2)) as ArrayBuffer;
    const b = (await t.get(3, 1, 2)) as ArrayBuffer;
    expect(asked).toEqual(["/api/maps/s/3/1/2"]);
    expect(a).not.toBe(b);
    expect(new Uint8Array(b)).toEqual(new Uint8Array([1, 2, 3]));
  });
  test("where the detail ends is asked once, for all that lies below", async () => {
    let n = 0;
    const t = new Tiles(set, (async () => (n++, new Response(null, { status: 204, headers: { "X-Map-Zoom": "9" } }))) as never);
    expect(await t.get(12, 8, 8)).toBe(9);
    expect(await t.get(12, 9, 9)).toBe(9); // the same tile of zoom 10
    expect(await t.get(14, 35, 33)).toBe(9);
    expect(await t.get(11, 4, 4)).toBe(9);
    expect(n).toBe(1);
    await t.get(12, 0, 0);
    expect(n).toBe(2);
  });
  test("tried again when the server is busy, not when it says no", async () => {
    let n = 0;
    const busy = new Tiles(set, (async () => (++n < 3 ? new Response(null, { status: 429 }) : new Response(tile))) as never, [1, 1]);
    expect(await busy.get(1, 0, 0)).toBeInstanceOf(ArrayBuffer);
    n = 0;
    const no = new Tiles(set, (async () => (n++, new Response(null, { status: 401 }))) as never, [1, 1]);
    await expect(no.get(1, 0, 0)).rejects.toThrow("couldn't be loaded");
    expect(n).toBe(1);
  });
});

test("the style asks nobody for anything: no fonts, pictures or addresses but ours", () => {
  for (const dark of [false, true]) {
    const s = styleOf({ dark, surface: dark ? "#1f1e1d" : "#ffffff", text: dark ? "#eeeeee" : "#1f1f1f" }, { id: "abc", zoom: 14, world: 9 }, "de-AT", ["system-ui", "Arial"]);
    const text = JSON.stringify(s);
    expect(text).not.toMatch(/https?:|glyphs|sprite|icon-image/);
    expect(Object.values(s.sources)).toMatchObject([{ tiles: ["hicmap://abc/{z}/{x}/{y}"], maxzoom: 14 }, { type: "geojson" }]);
    expect(new Set(s.layers.map((l) => l.id)).size).toBe(s.layers.length);
    expect(text).toContain('["get","name:de"],["get","name:en"],["get","name"]');
    expect(text).not.toMatch(/undefined|NaN/);
  }
  expect(landOf({ dark: false, surface: "#ffffff", text: "#000000" })).toBe("#f6f6f6");
});
