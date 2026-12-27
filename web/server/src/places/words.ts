// A name as the words it's found by: without accents, small letters, and one spelling for what is written in several ways ("Street",
// "St.", "Rue"; "North", "N"). The list of places is made with it (make-index.ts) and searched with it (find.ts): after a change
// here, raise INDEX_VERSION (index-file.ts) and make the list again.

const SAME: Record<string, string> = {
  str: "street", strasse: "street", rue: "street", sankt: "saint", sainte: "saint", ste: "saint", avenue: "ave", av: "ave", road: "rd", drive: "dr", boulevard: "blvd", boul: "blvd", bd: "blvd", lane: "ln", court: "ct", crescent: "cres", cr: "cres",
  place: "pl", square: "sq", highway: "hwy", autoroute: "hwy", parkway: "pkwy", terrace: "terr", trail: "trl", expressway: "expy", circle: "cir", chemin: "rd", mount: "mt", mont: "mt", mountain: "mt", fort: "ft",
  north: "n", south: "s", east: "e", west: "w", northeast: "ne", northwest: "nw", southeast: "se", southwest: "sw", nord: "n", sud: "s", est: "e", ouest: "w",
  // What it is, in French and English: the data has one or the other.
  centre: "center", theatre: "theater", harbour: "harbor", gardens: "garden", jardin: "garden", jardins: "garden", parc: "park", lac: "lake", riviere: "river", ile: "island", baie: "bay", plage: "beach", pont: "bridge", gare: "station", aeroport: "airport",
  basilique: "basilica", cathedrale: "cathedral", eglise: "church", musee: "museum", hopital: "hospital", bibliotheque: "library", universite: "university", marche: "market", tour: "tower", ecole: "school",
  and: "&", und: "&", et: "&", y: "&", first: "1st", second: "2nd", third: "3rd", fourth: "4th", fifth: "5th", sixth: "6th", seventh: "7th", eighth: "8th", ninth: "9th", tenth: "10th",
};
/** Words that can be left out of a name, on either side. */
const SMALL = new Set(["the", "&", "of", "de", "la", "le", "les", "du", "des", "der", "die", "das", "del", "el", "di", "da", "do", "l", "d"]);
const SIDES = new Set(["n", "s", "e", "w", "ne", "nw", "se", "sw"]);

const letters: Record<string, string> = { ß: "ss", ø: "o", ł: "l", đ: "d", ð: "d", þ: "th", ı: "i", æ: "ae", œ: "oe", "&": " and " };
const plain = (s: string) => s.replace(/\b([ld])['’]/gi, "$1 ").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/['’`´ʼ.]/g, "").replace(/[ßøłđðþıæœ&]/g, (c) => letters[c]!).replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** The words that count, in their order, each once. All of them when there are only small ones ("The The"). */
export function wordsIn(name: string): string[] {
  const all = plain(name).split(" ").filter(Boolean).map((w) => (Object.hasOwn(SAME, w) ? SAME[w]! : w));
  // "St." is a saint, but behind a name a street: "St. John St. W".
  all.forEach((w, i) => {
    if (w === "st") all[i] = i > 0 && (i === all.length - 1 || SIDES.has(all[i + 1]!)) ? "street" : "saint";
  });
  const main = all.filter((w) => !SMALL.has(w));
  return [...new Set(main.length ? main : all)];
}
/** "N", "West": a street has it or not, and often it isn't written. */
export const isSide = (word: string) => SIDES.has(word);

/** Words that say what something is, or little at all: without them a name can still be the same one. */
const COMMON = new Set([...SIDES, "street", "ave", "rd", "dr", "blvd", "ln", "ct", "cres", "pl", "sq", "hwy", "pkwy", "terr", "trl", "way", "center", "theater", "garden", "park", "lake", "river", "island", "bay", "beach", "bridge", "station", "airport", "basilica",
  "cathedral", "church", "museum", "hospital", "library", "university", "college", "market", "tower", "school", "building", "hall", "house", "hotel", "branch", "campus", "central", "main", "public", "city", "town", "national", "provincial", "state", "regional", "general",
  "international", "art", "arts", "gallery", "shopping", "mall", "store", "shop", "restaurant", "cafe", "terminal", "stadium", "arena", "community", "memorial", "historic", "site", "old", "new", "downtown", "area", "mt", "falls", "point", "harbor", "port", "zoo", "aquarium"]);
export const isCommon = (word: string) => COMMON.has(word);
const ROADS = new Set(["street", "ave", "rd", "dr", "blvd", "ln", "ct", "cres", "pl", "hwy", "pkwy", "terr", "way"]);
export const isRoad = (word: string) => ROADS.has(word);
