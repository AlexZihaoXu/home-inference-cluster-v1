/** This device's. */
export const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

/** Cities whose zone has an older name of theirs in some browsers. */
const NEWER: Record<string, string> = {
  "Asia/Calcutta": "Kolkata", "Asia/Katmandu": "Kathmandu", "Asia/Rangoon": "Yangon", "Asia/Saigon": "Ho Chi Minh City", "Europe/Kiev": "Kyiv",
  "America/Godthab": "Nuuk", "Atlantic/Faeroe": "Faroe", "Pacific/Truk": "Chuuk", "Pacific/Ponape": "Pohnpei",
};

/** "America/Argentina/Buenos_Aires" is Buenos Aires, in America. */
export function cityOf(id: string): { city: string; region: string } {
  const [region, ...rest] = id.split("/");
  return { city: NEWER[id] ?? (rest.at(-1) ?? region!).replaceAll("_", " "), region: rest.length ? region! : "" };
}

export interface ZoneNow { id: string; city: string; region: string; /** What the clock there shows. */ time: string; /** What it can be found by, in small letters. */ words: string[] }

const wordsOf = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** A zone at a moment; null: this browser doesn't know it. */
export function zoneNow(id: string, at: number): ZoneNow | null {
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: id, hour: "numeric", minute: "2-digit", timeZoneName: "long" }).formatToParts(at);
    const of = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
    const { city, region } = cityOf(id);
    const name = of("timeZoneName"); // "Eastern Standard Time"
    return { id, city, region, time: `${of("hour")}:${of("minute")} ${of("dayPeriod")}`, words: [...wordsOf(`${city} ${id} ${name}`), name.replace(/[^A-Z]/g, "").toLowerCase()] };
  } catch {
    return null;
  }
}

/** All that can be chosen, by city. */
export function zonesNow(at: number): ZoneNow[] {
  const ids = new Set([...(Intl.supportedValuesOf?.("timeZone") ?? [timeZone()]), "UTC"]);
  return [...ids].flatMap((id) => zoneNow(id, at) ?? []).sort((a, b) => a.city.localeCompare(b.city, "en"));
}

/** Those that have every word of `query`; the ones whose city begins with it first. */
export function findZones(all: readonly ZoneNow[], query: string): ZoneNow[] {
  const asked = wordsOf(query);
  if (!asked.length) return [...all];
  const first = (z: ZoneNow) => (wordsOf(z.city).join(" ").startsWith(asked.join(" ")) ? 0 : 1);
  return all.filter((z) => asked.every((w) => z.words.some((x) => x.startsWith(w)))).sort((a, b) => first(a) - first(b));
}
