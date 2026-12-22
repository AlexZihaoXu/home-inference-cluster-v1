// What counts as a <photos> tag. The server (which looks for the pictures) and the page (which shows them) read the tag
// on their own; both are tested with these.

/** A line, and its query and count, or null. */
export const PHOTO_LINES: Array<[line: string, tag: [query: string, count: number] | null]> = [
  ['<photos query="red panda in a tree" count="2"/>', ["red panda in a tree", 2]],
  ['<photos query="red panda" count="3" />', ["red panda", 3]],
  ["<photos count={3} query='red panda'>", ["red panda", 3]],
  ['<photos query={"red panda"} count={1}/>', ["red panda", 1]],
  ['  <Photo query="Mona Lisa"/>', ["Mona Lisa", 2]],
  ['<images query="x > y" count="9"></images>', ["x > y", 4]],
  ['<image query="CN Tower" count="0"/> and more', ["CN Tower", 1]],
  ['<photos query="  two\t  spaces " count="many"/>', ["two spaces", 2]],
  ['<photos query="Dürer\'s hare, Feldhase"/>', ["Dürer's hare, Feldhase", 2]],
  ['<photos query=""/>', null],
  ['<photos count="2"/>', null],
  ['<photos query="red pan', null],
  ['<photos query="red panda" count="2"', null],
  ['<photography query="x"/>', null],
  ['<image href="https://example.org/a.png"/>', null],
  ['See <photos query="red panda"/>', null],
  ['    <photos query="indented code"/>', null],
  ['`<photos query="inline code"/>`', null],
];

/** An answer and the queries in it. */
export const PHOTO_ANSWERS: Array<[text: string, queries: string[]]> = [
  ['Hi\n\n<photos query="a"/>\n\nand\n\n<photos query="b" count="1"/>', ["a", "b"]],
  ['```html\n<photos query="code"/>\n```\n<photos query="after"/>', ["after"]],
  ['~~~\n<photos query="never closed"/>', []],
  ['````\n```\n<photos query="still code"/>\n```\n````\n\n<photos query="after"/>', ["after"]],
  ['<photos query="half', []],
];
