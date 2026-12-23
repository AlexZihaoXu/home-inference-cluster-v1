// Unicode's normal forms, for texts of any length from outside.

/** More marks on one letter than any writing has. */
const MAX_MARKS = 64;

/** `s.normalize(form)`, but a text with an absurd pile of marks on one letter stays as it is: putting them in order takes the
 * square of their number, minutes for 200,000 of them, and this server has one thread. (U+FF9E and U+FF9F only become marks
 * in the compatibility forms.) */
export function normalized(s: string, form: "NFC" | "NFKC"): string {
  for (const m of s.matchAll(/[\p{M}\uff9e\uff9f]{2,}/gu)) if (m[0].length > MAX_MARKS) return s;
  return s.normalize(form);
}
