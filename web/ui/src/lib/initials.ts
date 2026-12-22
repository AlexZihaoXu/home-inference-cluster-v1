/** The first letters of a name, for the round mark in front of it. */
export const initialsOf = (name: string) =>
  name
    .split(/\s+/)
    .map((w) => [...w][0] ?? "")
    .slice(0, 2)
    .join("")
    .toUpperCase();
