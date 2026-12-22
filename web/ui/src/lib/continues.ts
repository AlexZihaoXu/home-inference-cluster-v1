/** `text` is `old` and more. While a reply is written this is asked on every frame, and only the end of `old` is compared:
 * what came before can't have changed (another text would not have the same letters just there). */
export function continues(text: string, old: string): boolean {
  if (text.length <= old.length) return text === old;
  const from = Math.max(0, old.length - 256);
  return text.slice(from, old.length) === old.slice(from);
}
