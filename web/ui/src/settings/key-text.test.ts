import { expect, test } from "bun:test";
import { aboutKey, addsNow, example, setupCommand } from "./key-text";

test("a key's line: which one it is, since when, and when it was last used", () => {
  const now = new Date(2026, 11, 22, 18, 0).getTime();
  const at = (d: number, h = 12) => new Date(2026, 11, d, h, 5).getTime();
  expect(aboutKey({ tail: "a1B2", createdAt: at(22), lastUsedAt: null }, now)).toBe("Ends in a1B2, made today, not used yet");
  expect(aboutKey({ tail: "a1B2", createdAt: at(1), lastUsedAt: at(22, 9) }, now)).toMatch(/^Ends in a1B2, made Dec 1, last used at 9:05\sAM$/);
  expect(aboutKey({ tail: "a1B2", createdAt: at(21), lastUsedAt: at(21) }, now)).toBe("Ends in a1B2, made yesterday, last used yesterday");
});

test("the examples are for this address and model, and the one for curl sends proper JSON", () => {
  const curl = example("curl", "http://host:8490/v1", "a-model");
  expect(curl.startsWith("curl http://host:8490/v1/chat/completions \\\n")).toBe(true);
  expect(JSON.parse(/-d '([\s\S]*)'$/.exec(curl)![1]!)).toEqual({ model: "a-model", messages: [{ role: "user", content: "Hello!" }] });
  const python = example("python", "http://host:8490/v1", "a-model");
  expect(python).toContain('base_url="http://host:8490/v1"');
  expect(python).toContain('model="a-model"');
});

test("the commands that set up a coding agent, one line for each kind of computer", () => {
  expect(setupCommand("unix", "http://host:8490")).toBe("curl -fsSL http://host:8490/connect.sh | bash");
  expect(setupCommand("windows", "http://host:8490")).toBe("irm http://host:8490/connect.ps1 | iex");
});

test("what the setup command adds: the models with their context", () => {
  const [a, b, c] = [{ name: "A", context: 307_200 }, { name: "B", context: 32_768 }, { name: "C", context: 8192 }];
  expect(addsNow([])).toBeNull();
  expect(addsNow([a!])).toBe("It adds A with 307,200 tokens of context.");
  expect(addsNow([a!, b!])).toBe("It adds A with 307,200 tokens of context and B with 32,768 tokens of context.");
  expect(addsNow([a!, a!, a!])).toBe("It adds 3 models with 307,200 tokens of context.");
  expect(addsNow([a!, b!, c!])).toBe("It adds 3 models with 8,192 to 307,200 tokens of context.");
});
