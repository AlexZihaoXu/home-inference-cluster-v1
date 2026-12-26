import { expect, test } from "bun:test";
import { problemHere, PROBLEMS, rounded, whereAmI } from "./location.ts";

const geo = (give: (ok: PositionCallback, no: PositionErrorCallback, o?: PositionOptions) => void) => ({ getCurrentPosition: give }) as unknown as Geolocation;
const AT = { latitude: 64.146582, longitude: -21.942639, accuracy: 14.2 };

test("rounded before it leaves the page, unless the exact place was chosen", async () => {
  expect(rounded(AT, false)).toEqual({ lat: 64.15, lon: -21.94, accuracy: 1000 });
  expect(rounded(AT, true)).toEqual({ lat: 64.14658, lon: -21.94264, accuracy: 14, exact: true });
  // How bad it is always goes along.
  expect(rounded({ ...AT, accuracy: 25_000 }, false).accuracy).toBe(25_000);
  const asked: unknown[] = [];
  const g = geo((ok, _no, o) => (asked.push(o), ok({ coords: AT } as GeolocationPosition)));
  expect(JSON.stringify(await whereAmI(false, g))).not.toContain("146");
  await whereAmI(true, g);
  expect(asked).toMatchObject([{ enableHighAccuracy: false }, { enableHighAccuracy: true, maximumAge: 0 }]);
});

test("each way it can fail has its words", async () => {
  for (const [code, problem] of [[1, "refused"], [2, "nowhere"], [3, "slow"]] as const) {
    expect(await whereAmI(false, geo((_ok, no) => no({ code } as GeolocationPositionError))).catch((p) => p)).toBe(problem);
    expect(PROBLEMS[problem]).toContain("write your town");
  }
  const any = geo(() => {});
  expect([problemHere(true, any), problemHere(false, any), problemHere(true, null as never)]).toEqual([null, "insecure", "missing"]);
});
