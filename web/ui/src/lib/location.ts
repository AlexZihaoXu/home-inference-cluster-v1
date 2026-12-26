// Where the person is, for a question of the model (components/Asking.tsx). Only after they said so, and rounded here, before
// anything leaves the page.

import type { GivenLocation } from "./api";

/** Why the browser didn't say it. */
export type Problem = "refused" | "nowhere" | "slow" | "insecure" | "missing";
export const PROBLEMS: Record<Problem, string> = {
  refused: "The browser wasn't allowed to share it. You can change that in its settings for this page, or write your town here.",
  nowhere: "Your device couldn't tell where it is. Try again, or write your town here.",
  slow: "It took too long to find out where you are. Try again, or write your town here.",
  insecure: "Browsers only share the location over https, and this page came without it. You can write your town instead.",
  missing: "This browser can't tell where you are. You can write your town instead.",
};

type Geo = Pick<Geolocation, "getCurrentPosition">;

/** What is in the way before anyone is asked. */
export function problemHere(secure = window.isSecureContext, geo: Geo | undefined = navigator.geolocation): Problem | null {
  return !secure ? "insecure" : !geo ? "missing" : null;
}

/** 2 decimals are about 1 km, 5 about 1 m. How exact it is goes along, and is never said better than that. */
export function rounded(c: { latitude: number; longitude: number; accuracy: number }, exact: boolean): GivenLocation {
  const f = exact ? 1e5 : 100;
  const round = (v: number) => Math.round(v * f) / f;
  return { lat: round(c.latitude), lon: round(c.longitude), accuracy: Math.max(exact ? 1 : 1000, Math.round(c.accuracy)), ...(exact ? { exact: true as const } : {}) };
}

/** Asks the browser, which asks the person if it has to. Rejects with a Problem. */
export function whereAmI(exact: boolean, geo: Geo = navigator.geolocation): Promise<GivenLocation> {
  return new Promise((resolve, reject: (p: Problem) => void) =>
    geo.getCurrentPosition(
      (at) => resolve(rounded(at.coords, exact)),
      (err) => reject(err.code === 1 ? "refused" : err.code === 3 ? "slow" : "nowhere"),
      // For a rounded one, where it was some minutes ago is good enough, and quicker.
      { enableHighAccuracy: exact, timeout: 20_000, maximumAge: exact ? 0 : 300_000 },
    ),
  );
}
