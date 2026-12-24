import { expect, test } from "bun:test";

const at = (path: string) => new URL(`../../${path}`, import.meta.url);

/** The size a PNG says it has. */
async function size(path: string): Promise<string> {
  const b = new DataView(await Bun.file(at(`public${path}`)).arrayBuffer());
  return `${b.getUint32(16)}x${b.getUint32(20)}`;
}

test("what installing it as an app needs is there", async () => {
  const html = await Bun.file(at("index.html")).text();
  expect(html).toContain('rel="manifest" href="/app.webmanifest"');
  expect(html).toContain('href="/icons/apple-180.png"');
  expect(await size("/icons/apple-180.png")).toBe("180x180");
  const m = await Bun.file(at("public/app.webmanifest")).json();
  expect(m.display).toBe("standalone");
  for (const i of m.icons) expect([i.src, await size(i.src)]).toEqual([i.src, i.sizes]);
  expect(m.icons.filter((i: { purpose?: string }) => !i.purpose).map((i: { sizes: string }) => i.sizes)).toEqual(["192x192", "512x512"]);
});
