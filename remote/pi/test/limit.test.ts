import { expect, test } from "bun:test";
import { Limits } from "../hic-core/src/limit.ts";

const setup = (o: { every?: number } = {}) => {
  const asked: string[] = [], is = { status: 200, body: { context_length: 458_752 } as unknown, key: "k" as string | undefined };
  let changed = 0;
  const limits = new Limits({ address: "https://hic.example", provider: "hic", key: async () => is.key, changed: () => { changed++; }, ...o,
    fetch: async (url, init) => { asked.push(`${url} ${new Headers(init?.headers ?? {}).get("authorization")}`); if (is.status === 0) throw new TypeError("no network"); return Response.json(is.body, { status: is.status }); } });
  return { limits, asked, is, changed: () => changed, model: (id = "a/b", provider = "hic") => ({ id, provider, contextWindow: 524_288 }) };
};

test("the model gets the length that HIC says, and is asked for again only after a while", async () => {
  const s = setup(), m = s.model();
  await s.limits.fit(m);
  await s.limits.fit(m);
  expect([m.contextWindow, s.changed(), s.asked]).toEqual([458_752, 1, ["https://hic.example/v1/models/a%2Fb Bearer k"]]);
  // Another object of the same model, as after /model: at once, without asking.
  const again = s.model();
  void s.limits.fit(again);
  expect([again.contextWindow, s.asked.length]).toEqual([458_752, 1]);
});

test("it changes while pi works, in both directions", async () => {
  const s = setup({ every: 0 }), m = s.model();
  await s.limits.fit(m);
  s.is.body = { context_length: 524_288 };
  await s.limits.fit(m);
  expect(m.contextWindow).toBe(524_288);
});

test("nothing changes without a good answer, nor for other providers", async () => {
  const s = setup({ every: 0 }), m = s.model(), other = s.model("x", "someone");
  await s.limits.fit(undefined);
  await s.limits.fit(other);
  expect(s.asked).toEqual([]);
  for (const [status, body] of [[0, {}], [401, { error: {} }], [500, { context_length: 5000 }], [200, {}], [200, { context_length: "9000" }], [200, { context_length: 0 }], [200, null]] as const) {
    Object.assign(s.is, { status, body });
    await s.limits.fit(m);
  }
  s.is.key = undefined;
  await s.limits.fit(m);
  expect([m.contextWindow, other.contextWindow, s.changed(), s.asked.length]).toEqual([524_288, 524_288, 0, 7]);
  await s.limits.fit(Object.freeze(s.model()));
});
