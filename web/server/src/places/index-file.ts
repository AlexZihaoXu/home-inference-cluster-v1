// What the list of places (places.sqlite, docs/maps.md) and those who make and read it agree on.

export const INDEX_FILE = "places.sqlite";
/** Of the tables and of the words in them (words.ts). A file with another one isn't read. */
export const INDEX_VERSION = 1;

/** The square of 0.05 degrees (up to 5.5 km) that a point is in. Those of a row are one after another. */
export const cellOf = (lat: number, lon: number) => rowOf(lat) * 10_000 + columnOf(lon);
export const rowOf = (lat: number) => Math.floor((lat + 90) * 20);
export const columnOf = (lon: number) => Math.floor((lon + 180) * 20);

/** Farther than this from a town, something can be in another region. */
export const SURE_KM = 40;

/** About how far a town goes from its middle, in km, by its people. (The suburbs of a large one often aren't in the data as towns.) */
export const reachOf = (t: { people: number }) => Math.min(18, Math.max(0.7, Math.sqrt(t.people) / 120));
