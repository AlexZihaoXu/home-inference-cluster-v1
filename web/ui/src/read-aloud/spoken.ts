// Written English as one says it: "$5.50" is "5 dollars 50", "e.g." is "for example", "1998" is "nineteen ninety-eight". What the
// voice's own dictionary gets right (12, 3.5, 10:30, 50%, NASA) stays as it is. No React here, so it can be tested with bun test.

const ONES = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const TENS = "- - twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const below100 = (n: number) => (n < 20 ? ONES[n]! : TENS[Math.floor(n / 10)]! + (n % 10 ? `-${ONES[n % 10]}` : ""));

/** "nineteen ninety-eight", "twenty twenty-six", "nineteen oh five". */
function year(y: string, decade: boolean): string {
  const [a, b] = [Number(y.slice(0, 2)), Number(y.slice(2))];
  const end = b === 0 ? "hundred" : b < 10 ? `oh ${ONES[b]}` : below100(b);
  return `${below100(a)} ${decade ? (b === 0 ? "hundreds" : `${end.replace(/y$/, "ie")}s`) : end}`;
}

const MONTHS = "January February March April May June July August September October November December".split(" ");
const CURRENCY: Record<string, [string, string]> = { $: ["dollar", "cent"], "€": ["euro", "cent"], "£": ["pound", "penny"], "¥": ["yen", ""] };
const LARGE: Record<string, string> = { k: "thousand", K: "thousand", M: "million", m: "million", B: "billion", bn: "billion", T: "trillion" };
const FRACTIONS: Record<string, string> = { "½": "one half", "¼": "one quarter", "¾": "three quarters", "⅓": "one third", "⅔": "two thirds", "1/2": "one half", "1/4": "one quarter", "3/4": "three quarters", "1/3": "one third", "2/3": "two thirds" };
const UNITS: Record<string, string> = {
  km: "kilometer", m: "meter", cm: "centimeter", mm: "millimeter", ft: "feet", mi: "mile", kg: "kilogram", g: "gram", mg: "milligram", lb: "pound", lbs: "pound", oz: "ounce",
  ml: "milliliter", mL: "milliliter", L: "liter", ms: "millisecond", s: "second", sec: "second", min: "minute", h: "hour", hr: "hour", hrs: "hour",
  KB: "kilobyte", kB: "kilobyte", MB: "megabyte", GB: "gigabyte", TB: "terabyte", GiB: "gibibyte", MiB: "mebibyte", MHz: "megahertz", GHz: "gigahertz", Hz: "hertz",
  W: "watt", kW: "kilowatt", kWh: "kilowatt hour", V: "volt", "km/h": "kilometers per hour", mph: "miles per hour", "m/s": "meters per second", "MB/s": "megabytes per second",
};
const SAME = /^(feet|.*hertz|.* per .*)$/;
const SHORT: Record<string, string> = { mr: "Mr", mrs: "Mrs", ms: "Ms", dr: "Dr", prof: "Professor", st: "Saint", jr: "Junior", sr: "Senior", vs: "versus", approx: "approximately", dept: "department", est: "estimated" };

const amount = (n: string) => Number(n.replaceAll(",", ""));
const letters = (s: string) => s.replace(/\./g, "").toUpperCase().split("").join(" ");

/** One line of text, without anything that only the eye needs. */
export function spoken(text: string): string {
  let s = ` ${text} `
    .replace(/[\u00a0\u2000-\u200a\u202f]/g, " ").replace(/[\u200b\u2060\ufeff\u00ad]/g, "").replace(/[‘’ʼ]/g, "'")
    .replace(/([\d#*])\ufe0f?\u20e3/g, " $1 ").replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\u200d\ufe0e\ufe0f]/gu, " ")
    // Other scripts: the voice would name each letter. A Greek one alone is a name (α, π).
    .replace(/(?:(?!\p{Script=Latin}|\p{Script=Greek}|\p{Script=Common}|\p{Script=Inherited})\p{L}\p{M}*)+/gu, " ").replace(/\p{Script=Greek}{2,}/gu, " ");

  // Abbreviations: their dots would end the sentence.
  s = s
    .replace(/\be\.\s?g\.,?/gi, "for example,").replace(/\bi\.\s?e\.,?/gi, "that is,").replace(/\betc\./gi, (_m, at: number, all: string) => (/^\s+[a-z(,]/.test(all.slice(at + 4)) ? "et cetera" : "et cetera."))
    .replace(/\b([AaPp])\.\s?[Mm]\.(\s+[A-Z]|\s*$)?/g, (_m, x: string, end?: string) => `${x.toUpperCase()}M${end === undefined ? "" : `.${end}`}`)
    .replace(/\bno\.\s(?=\d)/gi, "number ").replace(/\bfigs?\.\s(?=\d)/gi, "figure ").replace(/\bpp?\.\s(?=\d)/g, "page ")
    .replace(/\b(Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)\.?\s(?=\d)/g, (_m, x: string) => `${MONTHS.find((n) => n.startsWith(x.slice(0, 3)))} `)
    .replace(/\b(mrs?|ms|dr|prof|st|jr|sr|vs|approx|dept|est)\.(?=\s)/gi, (_m, x: string) => SHORT[x.toLowerCase()]!).replace(/\bvs\b/g, "versus")
    .replace(/\b([A-Z])\.\s(?=[A-Z]\.)/g, "$1 ").replace(/(?<=\s(?:[A-Z][a-z]+|[A-Z])\s)([A-Z])\.\s(?=[A-Z][a-z])/g, "$1 ")
    .replace(/\b(?:[A-Za-z]\.){2,}/g, (m, at: number, all: string) => letters(m) + (/^\s*$|^\s+[A-Z]/.test(all.slice(at + m.length)) && !/^\s+[A-Z][a-z]*\s+[A-Z]/.test(all.slice(at + m.length)) ? "." : ""));

  // Dates, money, years, ranges, units.
  const range = (a: string, b: string) => `${a} to ${b}`;
  s = s
    .replace(/\b(\d{4})-(0\d|1[0-2])-([0-2]\d|3[01])\b/g, (_m, y: string, m: string, d: string) => `${MONTHS[Number(m) - 1] ?? m} ${Number(d)}, ${y}`)
    .replace(/(?:\b(?:US|CA|AU|C|A))?([$€£¥])\s?(\d+(?:,\d{3})*(?:\.\d+)?)(?:\s?[–-]\s?\1?(\d+(?:,\d{3})*(?:\.\d+)?))?(?:\s?(k|K|M|m|B|bn|T)\b|\s(thousand|million|billion|trillion)\b)?/g, (_m, c: string, n: string, to: string | undefined, big?: string, word?: string) => money(c, n, to, big ? LARGE[big] : word))
    .replace(/(\d)\s?[–—]\s?(?=[$€£]?\d)/g, "$1 to ")
    .replace(/(?<![\d.,-])(\d{1,4})-(\d{1,4})(?![\d.-]|,\d)/g, (_m, a: string, b: string) => range(a, b))
    .replace(/°\s?C\b/g, " degrees Celsius").replace(/°\s?F\b/g, " degrees Fahrenheit").replace(/°/g, " degrees")
    .replace(/(?<![\w.])(\d+(?:,\d{3})*(?:\.\d+)?)(\s?)(km\/h|MB\/s|m\/s|mph|kWh|kW|km|cm|mm|kg|mg|lbs?|oz|ft|mi|m[lL]|ms|sec|min|hrs?|[KkMGT]B|[GM]iB|[GM]?Hz|[mghsLWV])(?![\w/²³])/g, (m, n: string, gap: string, u: string) => {
      if (u === "s" && !gap) return m; // the 90s
      const name = UNITS[u];
      return name ? `${n} ${name}${SAME.test(name) || amount(n) === 1 ? "" : "s"}` : m;
    })
    .replace(/(?<![\w.,/:])(1[1-9]\d\d|20[1-9]\d)(?![\w/:]|[.,]\d)('?s\b)?/g, (_m, y: string, d?: string) => year(y, !!d))
    .replace(/(?<![\w.,/:])(1[1-9]\d0|20[1-9]0)'?s\b/g, (_m, y: string) => year(y, true))
    .replace(/(?<=\d)[½¼¾⅓⅔]/g, (m) => ` and ${FRACTIONS[m]}`).replace(/[½¼¾⅓⅔]/g, (m) => FRACTIONS[m]!).replace(/(?<![\d/])[123]\/[234](?![\d/])/g, (m) => FRACTIONS[m] ?? m);

  // Signs.
  s = s
    .replace(/\bC#/g, "C sharp").replace(/\bF#/g, "F sharp").replace(/\bC\+\+/g, "C plus plus").replace(/#(?=\d)/g, "number ")
    .replace(/(?<=\w)\.(?=(?:js|ts|py|io|net|com|org|ai|md|json|txt|csv|pdf|html|css)\b)/gi, " dot ").replace(/(?<=\s)\.(?=[A-Za-z])/g, "dot ")
    .replace(/(\d)\s?[x×]\s?(?=\d)/g, "$1 by ").replace(/(\d)\s?[x×](?![\w])/g, "$1 times").replace(/×/g, " times ").replace(/÷/g, " divided by ")
    .replace(/[≈~](?=\s?[$€£]?\d)/g, " about ").replace(/±/g, " plus or minus ").replace(/≤|<=/g, " at most ").replace(/≥|>=/g, " at least ").replace(/≠|!=/g, " is not ")
    .replace(/(?<=\s)[-–]>|[-=]>|[→⇒➜]/g, ", ").replace(/<(?=\s?[\d-])/g, " less than ").replace(/>(?=\s?[\d-])/g, " more than ")
    .replace(/²/g, " squared").replace(/³/g, " cubed").replace(/√\s?/g, " the square root of ").replace(/&/g, " and ").replace(/−(?=\d)/g, "-")
    .replace(/(?<=\d)\/(?=\d)/g, " ").replace(/\/+/g, " ")
    .replace(/(?<=\w)-(?=[A-Za-z])/g, " ");

  // Pauses. What stands in parentheses is said between two commas.
  return s
    .replace(/\s*\(\s*\)/g, " ").replace(/\s\(/g, ", ").replace(/\)(?=[.,;:!?])/g, "").replace(/\)(?=\s+\S)/g, ",").replace(/[()]/g, " ")
    .replace(/\s*—\s*|\s+[–-]{1,2}\s+/g, " — ").replace(/["“”„«»*_~^\\|{}[\]<>`•·§¶†]/g, " ").replace(/\.{3,}/g, "…")
    .replace(/\s+/g, " ").replace(/\s+(?=[.,;:!?…])/g, "").replace(/[,;:]\s*(?=—)/g, " ").replace(/([,;:—])(?:\s*[,;:—])+/g, "$1").replace(/[,;:]+(?=[.!?…])/g, "").replace(/([.!?])[,;:]/g, "$1")
    .replace(/^[\s.,;:!?…—]+/, "").replace(/[\s,;—]+$/, "").trim();
}

function money(sign: string, n: string, to: string | undefined, big: string | undefined): string {
  const [one, cent] = CURRENCY[sign]!;
  const names = (v: string) => (one === "yen" || (amount(v) === 1 && !big) ? one : `${one}s`);
  if (to) return `${n} to ${to}${big ? ` ${big}` : ""} ${names(to)}`;
  if (big) return `${n} ${big} ${one === "yen" ? one : `${one}s`}`;
  const cents = /^([\d,]+)\.(\d\d)$/.exec(n);
  if (!cents || !cent) return `${n} ${names(n)}`;
  if (cents[1] === "0") return `${Number(cents[2])} ${Number(cents[2]) === 1 ? cent : cent === "penny" ? "pence" : `${cent}s`}`;
  return `${cents[1]} ${names(cents[1]!)}${cents[2] === "00" ? "" : ` ${Number(cents[2])}`}`;
}

const ENGLISH = new Set("the of and to is it that you for with are this be can or from your not have by but which they their has if at when there what how will use an as".split(" "));
const OTHER = new Set("de la le les des et du une est que el los las del en con por para una y der die das und ist nicht ein eine mit auf den zu het een van niet voor di che il per non sono della och att det som av på är na se je nie do jest w z ne não um uma os da em".split(" "));

/** Whether the voice, which only knows English, can read this. Mostly another script, or mostly another language's small words: no. */
export function isEnglish(text: string): boolean {
  const all = text.match(/\p{L}/gu)?.length ?? 0;
  const latin = text.match(/\p{Script=Latin}/gu)?.length ?? 0;
  if (latin < all * 0.6) return false;
  let ours = 0, theirs = 0;
  for (const w of text.toLowerCase().match(/\p{L}+/gu) ?? []) {
    if (ENGLISH.has(w)) ours++;
    else if (OTHER.has(w)) theirs++;
  }
  return theirs < 3 || ours >= theirs;
}
