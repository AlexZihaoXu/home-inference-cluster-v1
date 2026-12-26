// How the base map looks: quiet, in the app's own colours, so that what is on it stands out. The layers and kinds are the ones of the
// Protomaps basemap (docs.protomaps.com/basemaps/layers). The names are drawn with the fonts of the reader's device: none are loaded.

import { blend } from "@/lib/color";
import type { ExpressionSpecification, FilterSpecification, LayerSpecification, StyleSpecification } from "maplibre-gl";
import type { MapSet } from "./tiles";

export interface Look {
  dark: boolean;
  /** The surface the map lies on, and the text on it: #rrggbb. */
  surface: string;
  text: string;
}

export const SOURCE = "map";
/** What tiles are asked for under (engine.ts): only the page itself knows this address. */
export const SCHEME = "hicmap";

/** A name or a dot of ours (MapView.tsx): the base map keeps its own names away from there. */
export interface Taken {
  /** Longitude and latitude. */
  at: [number, number];
  /** The name as it's drawn, and on which side; "●" for a dot. */
  text: string;
  side: "right" | "left" | "above" | "below" | "middle";
}
const TAKEN = "taken";

/** The land shows before anything is loaded, too. */
export const landOf = ({ dark, surface, text }: Look) => blend(text, surface, dark ? 0.045 : 0.035);

export function styleOf(look: Look, set: MapSet, language: string, fonts: string[], taken: Taken[] = []): StyleSpecification {
  const { dark, surface, text } = look;
  const land = landOf(look);
  const on = (c: string, alpha: number) => blend(c, land, alpha);
  const water = dark ? on("#3f74b5", 0.3) : on("#7db4e6", 0.5);
  const green = dark ? on("#3f9a5c", 0.16) : on("#6cb87a", 0.24);
  const road = dark ? on(text, 0.17) : blend("#ffffff", surface, 0.85);
  const main = dark ? on(text, 0.25) : blend("#ffffff", surface, 0.9);
  const edge = on(text, dark ? 0 : 0.13);
  const mainEdge = on(text, dark ? 0 : 0.2);
  const quiet = on(text, dark ? 0.55 : 0.56);
  const strong = on(text, dark ? 0.78 : 0.76);
  const wet = dark ? blend("#8fbdf0", water, 0.6) : blend("#24598c", water, 0.68);

  // Sorted out by the browser's own language; else English, else as it's called there.
  const own = language.toLowerCase().split("-")[0]!;
  const name = ["coalesce", ...[...new Set([own, "en"])].map((l) => ["get", `name:${l}`]), ["get", "name"]] as unknown as ExpressionSpecification;
  const regular = fonts;
  const bold = [`${fonts[0]} Semibold`, ...fonts];

  const kind = (...k: string[]): FilterSpecification => ["match", ["get", "kind"], k, true, false];
  const and = (...f: FilterSpecification[]) => ["all", ...f] as FilterSpecification;
  const not = (k: string): FilterSpecification => ["!", ["to-boolean", ["get", k]]] as FilterSpecification;
  const by = (...stops: Array<[number, number]>) => ["interpolate", ["exponential", 1.6], ["zoom"], ...stops.flat()] as ExpressionSpecification;
  const straight = (...stops: Array<[number, number]>) => ["interpolate", ["linear"], ["zoom"], ...stops.flat()] as ExpressionSpecification;

  type Rest = { minzoom?: number; maxzoom?: number };
  const fill = (id: string, layer: string, filter: FilterSpecification, color: string, opacity: number | ExpressionSpecification = 1, rest: Rest = {}): LayerSpecification =>
    ({ id, type: "fill", source: SOURCE, "source-layer": layer, filter, paint: { "fill-color": color, "fill-opacity": opacity }, ...rest });
  const line = (id: string, layer: string, filter: FilterSpecification, color: string, width: number | ExpressionSpecification, rest: Rest & { dash?: number[]; opacity?: number | ExpressionSpecification } = {}): LayerSpecification => {
    const { dash, opacity = 1, ...zooms } = rest;
    return {
      id, type: "line", source: SOURCE, "source-layer": layer, filter, ...zooms,
      layout: { "line-cap": dash ? "butt" : "round", "line-join": "round" },
      paint: { "line-color": color, "line-width": width, "line-opacity": opacity, ...(dash ? { "line-dasharray": dash } : {}) },
    };
  };
  const words = (id: string, layer: string, filter: FilterSpecification, color: string, size: number | ExpressionSpecification, rest: Rest & { font?: string[]; along?: boolean; layout?: object } = {}): LayerSpecification => {
    const { font = regular, along, layout, ...zooms } = rest;
    return {
      id, type: "symbol", source: SOURCE, "source-layer": layer, filter: and(["has", "name"], filter), ...zooms,
      layout: { "text-field": name, "text-font": font, "text-size": size, "text-max-width": 8, "text-padding": 4, ...(along ? { "symbol-placement": "line", "symbol-spacing": 320 } : {}), ...layout } as never,
      paint: { "text-color": color, "text-halo-color": layer === "water" ? water : land, "text-halo-width": 1.4 },
    };
  };

  const highway = and(kind("highway"), not("is_link"));
  const major = and(kind("major_road"), not("is_link"));
  const minor = ["any", kind("minor_road", "other"), and(kind("highway", "major_road"), ["to-boolean", ["get", "is_link"]] as FilterSpecification)] as FilterSpecification;
  const wide = {
    minor: by([12, 0.6], [14, 2.2], [16, 7], [18, 22]),
    major: by([7, 0.4], [10, 1.1], [12, 2], [14, 4.4], [16, 11], [18, 30]),
    highway: by([4, 0.5], [7, 1], [10, 2], [12, 3], [14, 5.5], [16, 13], [18, 34]),
  };
  /** A little wider, underneath. */
  const under = {
    minor: by([12, 1], [14, 3.4], [16, 8.6], [18, 24]),
    major: by([7, 0.6], [10, 1.9], [12, 3.2], [14, 5.8], [16, 12.8], [18, 32.4]),
    highway: by([4, 0.8], [7, 1.7], [10, 3.2], [12, 4.4], [14, 7], [16, 15], [18, 36.6]),
  };

  const layers: LayerSpecification[] = [
    { id: "land", type: "background", paint: { "background-color": land } },
    fill("towns", "landuse", kind("residential", "commercial", "industrial", "railway"), on(text, dark ? 0.035 : 0.03), straight([8, 0], [9.5, 1], [13, 1], [14.5, 0]), { maxzoom: 14.5 }),
    fill("green", "landuse", kind("wood", "forest", "nature_reserve", "national_park", "protected_area", "scrub", "grassland", "grass", "meadow", "park", "garden", "village_green", "golf_course", "cemetery", "recreation_ground", "pitch", "allotments", "zoo", "dog_park"), green, straight([6, 0], [8, 0.7], [12, 1])),
    fill("sand", "landuse", kind("beach", "sand"), dark ? on("#c9a96a", 0.16) : on("#ecd9a4", 0.55), 1, { minzoom: 9 }),
    fill("runways", "landuse", kind("aerodrome", "runway", "taxiway"), on(text, 0.05), 1, { minzoom: 10 }),
    fill("water", "water", ["==", ["geometry-type"], "Polygon"], water),
    line("rivers", "water", kind("river"), water, by([7, 0.5], [10, 1.2], [14, 3], [18, 12]), { minzoom: 7 }),
    line("streams", "water", kind("stream", "canal"), water, by([12, 0.6], [16, 2.5], [18, 6]), { minzoom: 12 }),
    fill("piers", "landuse", kind("pier"), land, 1, { minzoom: 12 }),
    fill("squares", "landuse", kind("pedestrian"), dark ? on(text, 0.06) : blend("#ffffff", land, 0.55), 1, { minzoom: 13 }),
    fill("buildings", "buildings", kind("building"), on(text, dark ? 0.07 : 0.065), straight([13, 0], [14, 1]), { minzoom: 13 }),
    line("ferries", "roads", kind("ferry"), blend(wet, water, 0.45), 1, { minzoom: 8, dash: [4, 4] }),
    line("runway", "roads", kind("aeroway"), on(text, 0.1), by([10, 1], [13, 6], [16, 40]), { minzoom: 10 }),
    line("paths", "roads", kind("path"), on(text, dark ? 0.2 : 0.17), by([14, 0.7], [16, 1.4], [18, 3]), { minzoom: 14, dash: [2.5, 1.5] }),
    line("minor-edge", "roads", minor, edge, under.minor, { minzoom: 13 }),
    line("major-edge", "roads", major, edge, under.major, { minzoom: 9 }),
    line("highway-edge", "roads", highway, mainEdge, under.highway, { minzoom: 5 }),
    line("minor", "roads", minor, road, wide.minor, { minzoom: 12 }),
    line("major", "roads", major, road, wide.major, { minzoom: 7 }),
    line("highway", "roads", highway, main, wide.highway, { minzoom: 5 }),
    line("rails", "roads", and(kind("rail"), not("is_tunnel")), on(text, dark ? 0.28 : 0.26), by([9, 0.5], [14, 1.1], [18, 2.4]), { minzoom: 9 }),
    line("regions", "boundaries", kind("region"), on(text, 0.24), by([4, 0.6], [10, 1.2]), { minzoom: 4, dash: [3, 2.5] }),
    line("countries", "boundaries", kind("country"), on(text, 0.4), by([1, 0.6], [5, 1], [10, 1.8])),
    words("streets", "roads", kind("minor_road", "other", "path"), quiet, straight([14.5, 10.5], [18, 13]), { minzoom: 14.5, along: true }),
    words("roads", "roads", kind("highway", "major_road"), quiet, straight([12, 10.5], [18, 13.5]), { minzoom: 12, along: true }),
    words("river-names", "water", ["all", ["==", ["geometry-type"], "LineString"], kind("river", "canal")] as FilterSpecification, wet, 11, { minzoom: 10, along: true }),
    words("water-names", "water", ["==", ["geometry-type"], "Point"], wet, straight([2, 11], [10, 12.5]), { layout: { "text-letter-spacing": 0.04 } }),
    words("sights", "pois", kind("attraction", "museum", "castle", "station", "park", "zoo", "stadium", "university", "hospital", "aerodrome", "peak", "national_park", "theatre", "townhall"), quiet, 11, { minzoom: 13, layout: { "text-padding": 10 } }),
    words("quarters", "places", kind("neighbourhood", "macrohood"), quiet, straight([11, 10.5], [16, 13]), { minzoom: 11.5, maxzoom: 17, layout: { "text-letter-spacing": 0.03, "text-padding": 8 } }),
    words("towns-names", "places", kind("locality"), strong, ["interpolate", ["linear"], ["zoom"],
      3, ["interpolate", ["linear"], ["to-number", ["get", "population_rank"], 0], 9, 10.5, 15, 13],
      10, ["interpolate", ["linear"], ["to-number", ["get", "population_rank"], 0], 3, 11, 8, 13, 14, 18]] as ExpressionSpecification,
    { font: bold, maxzoom: 14.5, layout: { "symbol-sort-key": ["-", 0, ["to-number", ["get", "population_rank"], 0]] } }),
    words("region-names", "places", kind("region"), quiet, 11, { minzoom: 4.5, maxzoom: 8, layout: { "text-letter-spacing": 0.05, "text-padding": 12 } }),
    words("country-names", "places", kind("country"), strong, straight([1, 11], [6, 15]), { font: bold, maxzoom: 7.5, layout: { "text-letter-spacing": 0.03, "text-padding": 8 } }),
    // Not seen, only there: the topmost names are placed first, and the others go around them.
    {
      id: TAKEN, type: "symbol", source: TAKEN,
      layout: {
        "text-field": ["get", "text"], "text-font": bold, "text-size": 13, "text-max-width": 100, "text-padding": 3, "text-allow-overlap": true,
        "text-anchor": ["match", ["get", "side"], "right", "left", "left", "right", "above", "bottom", "below", "top", "center"],
        "text-offset": ["match", ["get", "side"], "right", ["literal", [0.9, 0]], "left", ["literal", [-0.9, 0]], "above", ["literal", [0, -0.8]], "below", ["literal", [0, 0.8]], ["literal", [0, 0]]],
      },
      paint: { "text-opacity": 0 },
    },
  ];
  return {
    version: 8,
    // `sparse`: where there is no tile, the closest one above it is drawn larger.
    sources: {
      [SOURCE]: { type: "vector", tiles: [`${SCHEME}://${set.id}/{z}/{x}/{y}`], minzoom: 0, maxzoom: set.zoom, sparse: true } as never,
      [TAKEN]: { type: "geojson", data: { type: "FeatureCollection", features: taken.map(({ at, text: t, side }) => ({ type: "Feature", properties: { text: t, side }, geometry: { type: "Point", coordinates: at } })) } },
    },
    layers,
  };
}
