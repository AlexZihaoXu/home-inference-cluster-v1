// What monitor and notify_on take as a pattern, what it finds, and that a bad one can't stop pi.

import { expect, test } from "bun:test";
import { finder, known, Refused, TooSlow } from "../hic-background-tasks/src/pattern.ts";

const has = (what: string, ...lines: string[]) => finder(what).find(lines).map((i) => lines[i]!);
const refusal = (what: string) => { try { finder(what); } catch (e) { expect(e).toBeInstanceOf(Refused); return (e as Error).message; } throw new Error(`${what} was taken`); };

test("patterns that are only words work as before", () => {
  expect(has("ready", "  VITE v7 READY in 90 ms", "not yet")).toEqual(["  VITE v7 READY in 90 ms"]);
  expect(has("Local:", "  Local:   http://localhost:5173/", "local")).toEqual(["  Local:   http://localhost:5173/"]);
  expect(has("error|failed", "2 FAILED", "an Error", "err")).toEqual(["2 FAILED", "an Error"]);
  expect(has("built in .* seconds", "built in 3.2 seconds", "built in seconds")).toEqual(["built in 3.2 seconds"]);
  expect(has("error|", "x", "error")).toEqual(["error"]);
  expect(["error|failed", "Local:.*http", "\\[vite\\]", "^FAIL", "a.+b", "compiled\\."].map((p) => finder(p).note)).toEqual(Array(6).fill(undefined));
});

test("regular expressions, also as grep, Python and others write them", () => {
  const yes: [string, string][] = [["\\d+ (tests? )?failed", "12 tests failed"], ["(?i)error", "ERROR"], ["(?i:error)", "ERROR"], ["\\berror\\b", "an error."], ["/fail|error/i", "Error"], ["error\\|failed", "failed"], ["[[:digit:]]+ ms", "30 ms"], ["\\<err\\>", "err 1"], ["(?P<n>\\d+) ms", "3 ms"], ["^FAIL", "  FAIL a.ts"], ["^\\s+at ", "    at main"], ["done$", "done"], ["\\p{Lu}\\w+ é", "Ab é"], ["exit code [12]", "exit code 2"], ["[Ee]rror", "error"], ["(\\w)\\1\\1", "aaa"]];
  for (const [p, l] of yes) expect([p, has(p, l)]).toEqual([p, [l]]);
  const no: [string, string][] = [["\\berror\\b", "errors"], ["^FAIL", "a FAIL"], ["done$", "done it"], ["exit code [12]", "exit code 3"], ["error\\|failed", "err|"], ["[Ee]rror", "rror"]];
  for (const [p, l] of no) expect([p, has(p, l)]).toEqual([p, []]);
});

test("signs that are meant as text neither match everything nor nothing, and it's said", () => {
  for (const p of ["[ERROR]", "[y/n]", "[OK]", "[plugin:vite]", "[pre-build]", "[ERROR]|[WARN]"]) {
    const l = `x ${p.split("|")[0]} y`;
    expect([p, has(p, l, "One of any words, 1/5: ok", "e")]).toEqual([p, [l]]);
    expect(finder(p).note).toContain(`"${p.split("|")[0]}" is taken as text, with its brackets`);
  }
  expect([has("[ERROR|WARN]", "[WARN] a", "roe"), finder("[ERROR|WARN]").note]).toEqual([["[WARN] a"], 'Note: "[ERROR|WARN]" is taken as "(ERROR|WARN)".']);
  // Both ways, as nobody knows which was meant.
  expect(has("listening (ready)", "listening ready", "Listening (ready)", "listening")).toEqual(["listening ready", "Listening (ready)"]);
  expect([has("$5.00", "it's $5.00"), has("run()", "run() failed"), has("/usr/lib/", "/usr/lib/x", "usr")]).toEqual([["it's $5.00"], ["run() failed"], ["/usr/lib/x"]]);
  expect([has("C++ (old)", "c++ (old)", "ccc"), has("main(", "main() {")]).toEqual([["c++ (old)"], ["main() {"]]);
  expect(finder("C++").note).toMatch(/^Note: "C\+\+" is taken as text, as it is not a valid regular expression \(.+\)\.$/);
  expect(finder(".*").note).toBe("Note: It matches every line.");
});

test("one that isn't valid is refused, with why and a way that works", () => {
  expect(refusal("(error|failed")).toMatch(/^"\(error\|failed" is not a valid regular expression: .+\. Put \\ before each sign that is meant as text, for example "\\\(error\|failed"$/);
  expect(refusal("C++|rust")).toEndWith('for example "C\\+\\+|rust"');
  expect(refusal("*error*")).toEndWith('"error" finds it anywhere in a line.');
  expect(refusal("x".repeat(1001))).toContain("too long");
  // An older version took it as text, and it comes over /reload.
  expect(known("C++|(rust").find(["c++", "ccc", "(rust"])).toEqual([0, 2]);
});

test("a bad pattern is given up soon, a slow one after a while, and a good one is quick", () => {
  for (const [p, l] of [["(a+)+$", `${"a".repeat(40)}!`], ["(.*)*x", "a".repeat(4000)], ["(\\w+\\s?)+$", `${"word ".repeat(700)}!`]] as const) {
    const t = performance.now();
    expect(() => finder(p).find([l])).toThrow(TooSlow);
    expect(performance.now() - t).toBeLessThan(2500);
    expect(has("(b+)+$", "b")).toEqual(["b"]); // pi goes on
  }
  const slow = finder("a.*b.*c.*d"), line = `${"a".repeat(1300)}b${"a".repeat(1300)}c${"a".repeat(1300)}`, t = performance.now();
  expect(() => { for (let i = 0; i < 1000; i++) slow.find([line]); }).toThrow(TooSlow);
  expect(performance.now() - t).toBeLessThan(5000);
  const many = Array.from({ length: 100_000 }, (_, i) => `GET /items/${i} 200 in ${i % 90} ms`), start = performance.now();
  expect(finder("\\b(error|failed)\\b|in 77 ms$").find(many).length).toBe(1111);
  expect(performance.now() - start).toBeLessThan(1000);
});
