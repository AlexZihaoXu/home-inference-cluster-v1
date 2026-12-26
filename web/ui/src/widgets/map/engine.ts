// The base map itself: MapLibre GL with tiles and colours of our own. Only this file and style.ts know it, and they are loaded
// when an answer has a map (MapView.tsx). It asks nobody but our own server: the tiles come through `hicmap:` addresses that are
// answered here, there are no fonts or pictures to load, and its worker is a file of ours.

import { addProtocol, clearPrewarmedResources, Map as MapLibre, prewarm, setWorkerUrl } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import { latOf, lonOf, MAX_ZOOM, minZoom, xOf, yOf, type Size, type View } from "./mercator";
import { SCHEME, styleOf, type Look, type Taken } from "./style";
import type { Tiles } from "./tiles";

setWorkerUrl(new URL(workerUrl, location.href).href);

let tiles: Tiles | null = null;
addProtocol(SCHEME, async ({ url }, abort) => {
  const [z, x, y] = url.split("/").slice(-3).map(Number) as [number, number, number];
  const t = await tiles!.get(z, x, y, abort.signal);
  // MapLibre looks for the tile above it then (`sparse`).
  if (typeof t === "number") throw Object.assign(new Error("no such tile"), { status: 404 });
  return { data: t };
});

/** Its workers stay for a while after the last map, for the next one. */
const REST_MS = 60_000;
let maps = 0;
let rest: ReturnType<typeof setTimeout> | undefined;

export interface Base {
  view(): View;
  go(v: View, ms: number): void;
  /** One finger moves it, and the wheel zooms: large, or tapped. Else the chat scrolls. */
  free(on: boolean): void;
  /** The colours, and where the base map's names have to stay away. */
  paint(look: Look, taken: Taken[]): void;
  resize(size: Size): void;
  /** What it shows now, as a picture. */
  still(into: HTMLCanvasElement): void;
  end(): void;
}

export interface Hooks {
  move(v: View, byReader: boolean): void;
  rest(): void;
  /** Everything in sight is drawn. */
  ready(): void;
  /** A wheel without Ctrl: the page scrolls instead. */
  blocked(): void;
  /** The browser took the graphics away. */
  lost(): void;
}

/** Throws when the browser can't draw it. */
export function createBase(box: HTMLElement, from: Tiles, view: View, size: Size, look: Look, taken: Taken[], free: boolean, hooks: Hooks): Base {
  tiles = from;
  const fonts = getComputedStyle(document.body).fontFamily.split(",").map((f) => f.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
  const language = navigator.language || "en";
  const style = (l: Look, taken: Taken[]) => styleOf(l, from.set, language, fonts, taken);
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const map = new MapLibre({
    container: box,
    style: style(look, taken),
    center: [lonOf(view.x), latOf(view.y)],
    zoom: view.zoom,
    minZoom: minZoom(size),
    maxZoom: MAX_ZOOM,
    attributionControl: false, // ours is always there (MapView.tsx)
    cooperativeGestures: !free,
    dragRotate: false,
    touchPitch: false,
    pitchWithRotate: false,
    boxZoom: false,
    trackResize: false,
    refreshExpiredTiles: false,
    maxTileCacheSize: 40,
    fadeDuration: still ? 0 : 160,
    validateStyle: false,
  });
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();
  maps++;
  clearTimeout(rest);
  prewarm();

  const viewOf = (): View => {
    const c = map.getCenter();
    const x = xOf(c.lng);
    return { x: x - Math.floor(x), y: yOf(c.lat), zoom: map.getZoom() };
  };
  map.on("move", (e) => hooks.move(viewOf(), !!(e as { originalEvent?: unknown }).originalEvent));
  map.on("moveend", () => hooks.rest());
  map.once("idle", () => hooks.ready());
  map.on("cooperativegestureprevented", (e) => e.gestureType === "wheel_zoom" && hooks.blocked());
  map.on("webglcontextlost", () => hooks.lost());
  // A tile that didn't come leaves a gap; there is nothing to say about it.
  map.on("error", () => {});

  return {
    view: viewOf,
    go: (v, ms) => {
      const to = { center: [lonOf(v.x), latOf(v.y)] as [number, number], zoom: v.zoom };
      if (ms && !still) map.easeTo({ ...to, duration: ms });
      else map.jumpTo(to);
    },
    free: (on) => (on ? map.cooperativeGestures.disable() : map.cooperativeGestures.enable()),
    paint: (l, t) => void map.setStyle(style(l, t), { diff: true }),
    resize: (s) => {
      map.setMinZoom(minZoom(s));
      map.resize();
    },
    still: (into) => {
      map.redraw();
      const c = map.getCanvas();
      // Half as sharp is enough for something that is out of sight.
      [into.width, into.height] = [Math.round(c.width / 2), Math.round(c.height / 2)];
      into.getContext("2d")?.drawImage(c, 0, 0, into.width, into.height);
    },
    end: () => {
      map.remove();
      if (--maps === 0) rest = setTimeout(() => maps === 0 && clearPrewarmedResources(), REST_MS);
    },
  };
}
