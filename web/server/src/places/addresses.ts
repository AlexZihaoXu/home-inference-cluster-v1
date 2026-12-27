// Addresses with a house number, which our own list of places doesn't have (find.ts): from public address services, each for its country
// and without an account. Such a service learns the address, and nothing else: not who asks, nor in which chat. So only what is written
// like an address in its country goes there; every other place is looked up here. Nothing of it goes to the log.
// Another country is another entry in SERVICES.

import { readText } from "../web/search.ts";
import { isRoad, isSide, wordsIn } from "./words.ts";

export interface FoundAddress { name: string; where: string; lat: number; lon: number }
/** "exact": that address. "across": the number beside it, on the other side of the street. "similar": something else that is called nearly
 * so, "1000 S Van Ness Ave" for "1000 Van Ness Ave". */
export interface Looked { how: "exact" | "across" | "similar" | "none"; found: FoundAddress[] }
export interface AddressService {
  /** Whose it is, for people. */
  name: string;
  /** As the list of places calls it. */
  country: string;
  /** Whether that is how addresses are written there, without the town. */
  isAddress(street: string): boolean;
  url(address: string): string;
  /** Throws when the reply isn't one. */
  parse(reply: unknown): FoundAddress[];
}

const KEEP = /^(?:[NS]?[EW]|[NS])$/;
/** "1500 MISSION ST" → "1500 Mission St", "12 NW 5TH AVE" → "12 NW 5th Ave". */
const calm = (s: string) => s.split(" ").map((w) => (KEEP.test(w) ? w : w.toLowerCase().replace(/^\p{L}|(?<=[-'])\p{L}/gu, (c) => c.toUpperCase()))).join(" ");

/** geocoding.geo.census.gov: it knows the numbers at both ends of a block, and says where between them one is. */
const US: AddressService = {
  name: "US Census Bureau", country: "United States",
  isAddress: (street) => /^\d+[a-z]?(?:-\d+)?\s+\S*\p{L}/iu.test(street),
  url: (address) => `https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?${new URLSearchParams({ address, benchmark: "Public_AR_Current", format: "json" })}`,
  parse(reply) {
    const list = (reply as { result?: { addressMatches?: unknown } } | null)?.result?.addressMatches;
    if (!Array.isArray(list)) throw new Error("not a reply");
    return (list as Array<{ matchedAddress?: unknown; coordinates?: { x?: unknown; y?: unknown } }>).flatMap((m) => {
      const [street = "", town = "", state = "", code = ""] = String(m.matchedAddress ?? "").slice(0, 200).split(",").map((p) => p.trim());
      return street ? [{ name: calm(street), where: [calm(town), `${state} ${code}`.trim()].filter(Boolean).join(", "), lat: Number(m.coordinates?.y ?? NaN), lon: Number(m.coordinates?.x ?? NaN) }] : [];
    });
  },
};
export const SERVICES: readonly AddressService[] = [US];

const ROOM = /(?:\b(?:apt|apartment|unit|suite|ste|floor|fl|room|rm)\b\.?|#)\s*[\w-]+/gi;
/** The street that was asked for, and not one of a similar name. (A service may leave out what it doesn't know, or change it.) */
export function sameStreet(asked: string, found: string, several = false): boolean {
  const [a, f] = [wordsIn(asked.replace(ROOM, " ")), wordsIn(found)];
  // "826 Valencia" is on Valencia Street. Of "100 Main St", N and S may both be there: then it's one of them.
  return a.every((w) => f.includes(w)) && f.every((w) => a.includes(w) || isRoad(w) || (several && isSide(w)));
}
/** The number on the other side of the street: 1001 for 1000. */
const across = (street: string) => street.replace(/^\d+/, (n) => String(Number(n) % 2 ? Number(n) - 1 : Number(n) + 1));

const TIMEOUT_MS = 8_000;
const MAX_REPLY = 256 * 1024;

export class Addresses {
  constructor(private readonly opt: { fetch?: typeof fetch; services?: readonly AddressService[]; timeoutMs?: number } = {}) {}
  private get services() {
    return this.opt.services ?? SERVICES;
  }
  get countries(): string[] {
    return this.services.map((s) => s.country);
  }
  /** Who to ask about it, if it's an address there. */
  serviceFor(street: string, country: string | null): AddressService | null {
    return this.services.find((s) => s.country === country && s.isAddress(street)) ?? null;
  }
  /** `street`: with its number, `rest`: the town and what follows. Null: the service can't be asked right now. */
  async find(service: AddressService, street: string, rest: string, signal?: AbortSignal): Promise<Looked | null> {
    const at = (s: string) => this.ask(service, [s, rest].filter(Boolean).join(", "), signal);
    const same = (s: string, list: FoundAddress[]) => list.filter((a) => sameStreet(s, a.name, list.length > 1));
    const first = await at(street);
    if (!first) return null;
    const exact = same(street, first);
    if (exact.length) return { how: "exact", found: exact };
    // Some streets are known on one side only.
    const other = across(street), beside = other === street ? [] : same(other, (await at(other)) ?? []);
    if (beside.length) return { how: "across", found: beside };
    return { how: first.length ? "similar" : "none", found: first };
  }

  private async ask(service: AddressService, address: string, signal?: AbortSignal): Promise<FoundAddress[] | null> {
    const late = AbortSignal.timeout(this.opt.timeoutMs ?? TIMEOUT_MS);
    try {
      const res = await (this.opt.fetch ?? fetch)(service.url(address), { headers: { Accept: "application/json" }, redirect: "error", signal: signal ? AbortSignal.any([signal, late]) : late });
      if (!res.ok) return null;
      return service.parse(JSON.parse(await readText(res, MAX_REPLY))).filter((a) => Math.abs(a.lat) <= 90 && Math.abs(a.lon) <= 180).slice(0, 4);
    } catch {
      return null;
    }
  }
}
