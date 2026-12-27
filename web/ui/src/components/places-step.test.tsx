import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PlacesDetails } from "./WebSteps.tsx";

test("what a look on the map found: where it is, how far, what isn't there, and what is only close to it", () => {
  const text = renderToStaticMarkup(<PlacesDetails v={{ kind: "places", places: [
    { asked: "Harpa, Reykjavík", found: [{ name: "Harpa", about: "theatre, Reykjavík, Iceland", km: 0.42 }] },
    { asked: "Akureyri", found: [{ name: "Akureyri", about: "town, Iceland", km: 248.6 }] },
    { asked: "Atlantis", found: [] },
    { asked: "Old Harbour Museum Building", found: [{ name: "Old Harbour Museum", about: "museum, Reykjavík, Iceland" }], weak: true },
  ] }} />).replace(/<[^>]+>/g, "|").replace(/\|+/g, "|");
  expect(text).toBe("|Harpa|theatre, Reykjavík, Iceland, 400\u00a0m away|Akureyri|town, Iceland, 249\u00a0km away|Atlantis|Not found|Old Harbour Museum|The closest to &quot;Old Harbour Museum Building&quot;: museum, Reykjavík, Iceland|");
});
