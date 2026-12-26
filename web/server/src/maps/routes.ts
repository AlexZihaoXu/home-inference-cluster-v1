// The tiles of the maps in answers, for the page (docs/maps.md). Which ones somebody asks for says what they look at: it's
// neither kept nor logged, also not when something fails.

import { gunzipSync } from "node:zlib";
import { HttpError, json, type Route, signedIn } from "../http.ts";
import { RateLimit } from "../shares/limit.ts";
import type { Maps } from "./maps.ts";

/** The page is told so when a tile isn't there: the zoom at which its place is. (Not 404: that is normal, and would fill the browser's console.) */
const ZOOM_HEADER = "X-Map-Zoom";

export function mapRoutes({ maps, clock }: { maps?: Maps; clock: () => number }): Route[] {
  // A large map that is moved quickly takes some 20 a second.
  const limit = new RateLimit(800, 80, clock);
  return [
    signedIn("GET", "/api/maps", () => json({ map: maps?.now ?? null })),
    signedIn("GET", "/api/maps/:set/:z/:x/:y", async ({ req, params }, me) => {
      const wait = limit.take(me.user.id);
      if (wait > 0) throw new HttpError(429, "Too many requests. Try again in a moment.", undefined, { "Retry-After": String(wait) });
      const [z, x, y] = [params.z!, params.x!, params.y!].map((n) => (/^\d{1,7}$/.test(n) ? Number(n) : NaN)) as [number, number, number];
      if (!maps || !(z <= 20 && x < 2 ** z && y < 2 ** z)) throw new HttpError(404, "not found");
      let tile: Buffer | number;
      try {
        tile = await maps.tile(z, x, y);
      } catch (err) {
        console.error("maps: a tile can't be read:", (err as { code?: string }).code ?? (err as Error).message);
        throw new HttpError(500, "The map can't be read.");
      }
      // For a day: the address changes with the files, and nobody else on the way may keep it.
      const keep = { "Cache-Control": "private, max-age=86400" };
      if (typeof tile === "number") return new Response(null, { status: 204, headers: { ...keep, [ZOOM_HEADER]: String(tile) } });
      const packed = /\bgzip\b/.test(req.headers.get("accept-encoding") ?? "");
      return new Response(new Uint8Array(packed ? tile : gunzipSync(tile)), {
        headers: { "Content-Type": "application/x-protobuf", ...(packed ? { "Content-Encoding": "gzip" } : {}), Vary: "Accept-Encoding", ...keep, "Cross-Origin-Resource-Policy": "same-origin" },
      });
    }),
  ];
}
