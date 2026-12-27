// Makes towns.txt.zst, the list of towns that places.ts reads. Only run by hand, when the list should be newer:
//
//   mkdir geonames && cd geonames
//   for f in cities5000.zip admin1CodesASCII.txt countryInfo.txt; do curl -O https://download.geonames.org/export/dump/$f; done
//   bun src/places/make-list.ts geonames
//
// The data is from GeoNames (https://www.geonames.org), under CC BY 4.0. They change the files every day and publish no checksums,
// so these are those of the files that were looked at, on 2026-12-26. For newer ones: look at them, then change the lines here.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const FILES = {
  "cities5000.zip": [5_742_396, "de75694f7e3e50bb7172cb66edec338d2c5f734bd1b99d19d7c149acf0a7711d"],
  "admin1CodesASCII.txt": [149_456, "f8f097f17c62ce2d751a235be3cae5ca5d099c5794d8eab3afb0385f08f05813"],
  "countryInfo.txt": [32_112, "79f8f59ea01cbb40438bf1856dd6c2ff201f03f8fc72d0530b2646aaf603ef04"],
} as const;
/** Parts of a town, and places where nobody lives any more. */
const NOT_TOWNS = new Set(["PPLX", "PPLA5", "PPLH", "PPLQ", "PPLW", "PPLCH"]);

/** Written for GeoNames' own people, and not towns: a bus depot, a hospital, a radio amateur's house. By their numbers there. */
const NOT_NAMES = new Set(["8739860", "11280527", "13526888", "13526889"]);
/** Doubles that are marked in the name ("… DUPLICATE OF https://…"), and parts of a town that aren't marked ("Seen (Kreis 3)"). */
const NOT_ONE = /\bduplicate\b|\(Kreis \d+\)/i;
/** What no name has. If one does, look at it, and at the lines above. */
const ODD = /:\/\/|www\.|@|\.(com|org|net|html?)\b/i;

const folder = process.argv[2];
if (!folder) throw new Error("usage: bun src/places/make-list.ts FOLDER (with the files from GeoNames)");
for (const [name, [size, sum]] of Object.entries(FILES)) {
  const bytes = readFileSync(join(folder, name));
  if (bytes.length !== size || new Bun.CryptoHasher("sha256").update(bytes).digest("hex") !== sum) throw new Error(`${name} is another file than the one that was looked at`);
}
/** Lines of columns, without the comments. */
const rows = (text: string) => text.split(/\r?\n/).filter((l) => l && !l.startsWith("#")).map((l) => l.split("\t"));
const text = (name: string) => readFileSync(join(folder, name), "utf8");
const plain = (s: string | undefined, what: string) => {
  const t = (s ?? "").normalize("NFC").trim();
  if (!t || t.length > 100 || /[\p{Cc}<>"]/u.test(t) || ODD.test(t)) throw new Error(`${what}: ${JSON.stringify(t.slice(0, 120))}`);
  return t;
};

const countries = new Map(rows(text("countryInfo.txt")).map((r) => [r[0]!, plain(r[4], "country")]));
const regions = new Map(rows(text("admin1CodesASCII.txt")).map((r) => [r[0]!, plain(r[1], "region")]));
const unpacked = Bun.spawnSync(["unzip", "-p", join(folder, "cities5000.zip"), "cities5000.txt"], { maxBuffer: 64 << 20 });
if (!unpacked.success) throw new Error("cities5000.zip can't be unpacked");

/** By country and region, the largest towns first. */
const groups = new Map<string, Map<string, Array<{ line: string; people: number }>>>();
let count = 0;
for (const r of rows(unpacked.stdout.toString("utf8"))) {
  if (r.length !== 19) throw new Error(`a line with ${r.length} columns`);
  if (r[6] !== "P" || NOT_TOWNS.has(r[7]!)) continue;
  if (NOT_NAMES.has(r[0]!) || NOT_ONE.test(r[1]!)) continue;
  if (r[8] === "FR" && /^Paris \d\d /.test(r[1]!)) continue; // "Paris 16 Passy", which isn't marked as a part
  const [name, country, lat, lon, people] = [plain(r[1]!.replace(/ *\[[^\]]*\]/g, "").replace(/\( +/g, "("), "town"), countries.get(r[8]!), Number(r[4]), Number(r[5]), Number(r[14])];
  if (!country || !(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180) || !(people >= 0)) throw new Error(`a line that isn't right: ${r[0]}`);
  // Thousandths of a degree (about 100 m), and two digits of the number of people: more isn't needed to say what is near.
  const round = Number(people.toPrecision(2));
  const list = groups.get(country) ?? groups.set(country, new Map()).get(country)!;
  const region = regions.get(`${r[8]}.${r[10]}`) ?? "";
  if (!list.has(region)) list.set(region, []);
  list.get(region)!.push({ line: `${name}\t${Math.round(lat * 1000)}\t${Math.round(lon * 1000)}\t${round}`, people: round });
  count++;
}
const by = <T>(m: Map<string, T>) => [...m].sort(([a], [b]) => (a < b ? -1 : 1));
const out = ["# Towns, from GeoNames (geonames.org), CC BY 4.0, shortened. = country, - region, then name, latitude and longitude in thousandths of a degree, people."];
for (const [country, list] of by(groups)) {
  out.push(`=${country}`);
  for (const [region, towns] of by(list)) out.push(`-${region}`, ...towns.sort((a, b) => b.people - a.people || (a.line < b.line ? -1 : 1)).map((t) => t.line));
}
const packed = Bun.zstdCompressSync(Buffer.from(out.join("\n")), { level: 22 });
writeFileSync(join(import.meta.dir, "towns.txt.zst"), packed);
console.log(`${count} towns, ${out.join("\n").length} characters, ${packed.length} bytes packed`);
