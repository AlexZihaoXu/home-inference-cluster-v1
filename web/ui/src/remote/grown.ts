/** So much of the beginning is looked for. */
const HEAD = 200;

/** Of a text that grows, only the end came: all that is known of it now. Null when `next` doesn't go on from `known`. */
export function goesOn(known: string, next: string): string | null {
  if (next.startsWith(known)) return next;
  const head = next.slice(0, HEAD);
  if (!head) return null;
  for (let i = known.indexOf(head); i >= 0; i = known.indexOf(head, i + 1)) {
    if (next.startsWith(known.slice(i))) return known.slice(0, i) + next;
  }
  return null;
}
