import { afterEach, expect, test } from "bun:test";
import { hold, seen } from "./seen";

const real = { fetch: globalThis.fetch, revoke: URL.revokeObjectURL };
afterEach(() => {
  globalThis.fetch = real.fetch;
  URL.revokeObjectURL = real.revoke;
});

test("a picture that is shown stays, others make room", async () => {
  const asked: string[] = [], gone: string[] = [];
  globalThis.fetch = (async (url: string) => (asked.push(url), new Response("x"))) as unknown as typeof fetch;
  URL.revokeObjectURL = (url) => void gone.push(url);
  const release = hold("s", "shown", 0);
  const first = await seen("s", "shown", 0);
  for (let n = 0; n < 80; n++) await seen("s", "other", n);
  await Bun.sleep(0);
  expect(gone.length).toBe(21);
  expect(gone).not.toContain(first);
  expect(await seen("s", "shown", 0)).toBe(first);
  release();
  await seen("s", "other", 80);
  await Bun.sleep(0);
  expect(gone).toContain(first);
  expect(asked.length).toBe(82);
});
