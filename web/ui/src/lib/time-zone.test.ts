import { expect, test } from "bun:test";
import { cityOf, findZones, zoneNow, zonesNow } from "./time-zone";

const AT = Date.UTC(2026, 11, 25, 22, 5);
const all = zonesNow(AT);
const found = (q: string) => findZones(all, q).map((z) => z.city);

test("a zone is shown by its city, with the time there", () => {
  expect(cityOf("America/Argentina/Buenos_Aires")).toEqual({ city: "Buenos Aires", region: "America" });
  expect(cityOf("Asia/Calcutta").city).toBe("Kolkata");
  expect(cityOf("UTC")).toEqual({ city: "UTC", region: "" });
  expect(zoneNow("America/Toronto", AT)).toMatchObject({ city: "Toronto", time: "5:05 PM" });
  expect(zoneNow("Nowhere/Land", AT)).toBe(null);
});

test("it's found by city, region, or the zone's name", () => {
  expect(found("toro")).toEqual(["Toronto"]);
  expect(found("new y")[0]).toBe("New York");
  expect(found("sao paulo")).toEqual(["Sao Paulo"]);
  expect(found("eastern")).toContain("Toronto");
  expect(found("est")).toContain("New York");
  expect(found("asia tokyo")).toEqual(["Tokyo"]);
  expect(found("UTC")).toContain("UTC");
  expect(found("zzz")).toEqual([]);
  expect(found(" ")).toHaveLength(all.length);
});
