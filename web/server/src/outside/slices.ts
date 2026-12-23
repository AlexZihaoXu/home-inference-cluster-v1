// The messages of a request as the very bytes they came as: a conversation's name is made of those (nodes/threads.ts), and
// JSON.parse doesn't keep them.

const [QUOTE, BACKSLASH, COMMA, COLON, OPEN, CLOSE, LIST, END] = [...'"\\,:{}[]'].map((c) => c.charCodeAt(0)) as [number, number, number, number, number, number, number, number];
const isSpace = (c: number | undefined) => c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09;

/** The elements of the list `name` in an object, or null if there is no such list. `b` must be valid JSON. */
export function elementsOf(b: Buffer, name: string): Buffer[] | null {
  let i = 0;
  const space = () => {
    while (isSpace(b[i])) i++;
  };
  const string = () => {
    for (const from = i; ; ) {
      i = b.indexOf(QUOTE, i + 1);
      if (i < 0) throw new Error("not JSON");
      let n = 0;
      while (b[i - 1 - n] === BACKSLASH && i - 1 - n > from) n++;
      if (n % 2 === 0) return void i++;
    }
  };
  const value = () => {
    if (b[i] === QUOTE) return string();
    if (b[i] !== OPEN && b[i] !== LIST) {
      while (i < b.length && b[i] !== COMMA && b[i] !== CLOSE && b[i] !== END && !isSpace(b[i])) i++;
      return;
    }
    for (let depth = 0; ; ) {
      const c = b[i];
      if (c === undefined) throw new Error("not JSON");
      if (c === QUOTE) {
        string();
        continue;
      }
      i++;
      if (c === OPEN || c === LIST) depth++;
      else if ((c === CLOSE || c === END) && --depth === 0) return;
    }
  };
  /** What is between two brackets, one after the other. */
  const each = (end: number, one: () => void) => {
    i++;
    for (space(); b[i] !== end; space()) {
      if (i >= b.length) throw new Error("not JSON");
      if (b[i] === COMMA) i++;
      else one();
    }
    i++;
  };

  let found: Buffer[] | null = null;
  space();
  if (b[i] !== OPEN) return null;
  each(CLOSE, () => {
    const at = i;
    string();
    const key = JSON.parse(b.toString("utf8", at, i)) as string;
    space();
    if (b[i++] !== COLON) throw new Error("not JSON");
    space();
    if (key !== name) return value();
    if (b[i] !== LIST) {
      found = null; // as with JSON.parse, the last one counts
      return value();
    }
    const list: Buffer[] = [];
    each(END, () => {
      const at = i;
      value();
      list.push(b.subarray(at, i));
    });
    found = list;
  });
  return found;
}
