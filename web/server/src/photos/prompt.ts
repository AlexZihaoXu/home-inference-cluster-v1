/** Teaches the model the <photos> tag (kept short: it is part of every request). */
export const PHOTOS_PROMPT =
  'Photos: a line of its own like <photos query="red panda in a tree" count="2"/> shows 1 to 4 pictures from an image search. Add one when the answer is about something to look at, also when the question is short: an animal, plant, place or trip, building, style, artwork, product, telling two apart, a knot or other handwork, or when asked. ' +
  `Never for small talk, code, math, decoration or private people. The query says exactly what to show and its kind ("axolotl animal"). You can't see the pictures, so don't describe them.`;
