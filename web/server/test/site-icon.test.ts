import { describe, expect, test } from "bun:test";
import { Store } from "../src/db.ts";
import { checkHost, iconCandidates, mentionsHost, registrableHost, SiteIcons, sniffIcon } from "../src/web/site-icon.ts";
import { addUser } from "./helpers.ts";

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3]);
const ico = new Uint8Array([0, 0, 1, 0, 1, 0, 16, 16, 0, 0, 1, 0, 32, 0]);
const text = (s: string) => new TextEncoder().encode(s);

describe("site icons", () => {
  test("only raster images, by their bytes", () => {
    expect(sniffIcon(png)).toBe("image/png");
    expect(sniffIcon(ico)).toBe("image/x-icon");
    expect(sniffIcon(text("GIF89a\x01\x00\x01\x00\x00\x00"))).toBe("image/gif");
    expect(sniffIcon(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]))).toBe("image/jpeg");
    expect(sniffIcon(text("RIFF\x10\x00\x00\x00WEBPVP8 "))).toBe("image/webp");
    expect(sniffIcon(text('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBeNull();
    expect(sniffIcon(text("<!doctype html><html><body>not found</body></html>"))).toBeNull();
    expect(sniffIcon(new Uint8Array([0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0]))).toBeNull(); // an icon file with no images
    expect(sniffIcon(png.subarray(0, 8))).toBeNull();
  });

  test("hosts: public names only; where to look", () => {
    expect(checkHost("En.Wikipedia.org.")).toBe("en.wikipedia.org");
    for (const bad of ["localhost", "10.0.0.1", "127.0.0.1", "foo", "a.local", "x.ts.net", "a/b.com", "user@x.com", "x.com:22", "", "[::1]"]) {
      expect(() => checkHost(bad)).toThrow();
    }
    expect(registrableHost("en.wikipedia.org")).toBe("wikipedia.org");
    expect(registrableHost("www.bbc.co.uk")).toBe("bbc.co.uk");
    expect(registrableHost("github.com")).toBe("github.com");
    expect(iconCandidates("en.wikipedia.org")).toEqual([
      "https://en.wikipedia.org/favicon.ico",
      "https://wikipedia.org/favicon.ico",
      "https://en.wikipedia.org/apple-touch-icon.png",
    ]);
    expect(iconCandidates("github.com")).toEqual(["https://github.com/favicon.ico", "https://github.com/apple-touch-icon.png"]);
  });

  test("the first candidate that is an image; failures remembered; one fetch per host at a time", async () => {
    const calls: string[] = [];
    let now = 0;
    const icons = new SiteIcons({
      now: () => now,
      fetch: async (u) => {
        calls.push(u);
        await Bun.sleep(5);
        if (u === "https://wikipedia.org/favicon.ico") return { status: 200, body: png, truncated: false };
        if (u.startsWith("https://big.example.com/")) return { status: 200, body: png, truncated: true };
        if (u.startsWith("https://svg.example.com/")) return { status: 200, body: text("<svg></svg>  "), truncated: false };
        return { status: 404, body: new Uint8Array(), truncated: false };
      },
    });
    const [a, b] = await Promise.all([icons.get("en.wikipedia.org"), icons.get("en.wikipedia.org")]);
    expect(a?.mime).toBe("image/png");
    expect(b).toBe(a);
    expect(calls).toEqual(["https://en.wikipedia.org/favicon.ico", "https://wikipedia.org/favicon.ico"]);
    await icons.get("en.wikipedia.org");
    expect(calls.length).toBe(2); // cached

    expect(await icons.get("big.example.com")).toBeNull(); // cut off: not an icon
    expect(await icons.get("svg.example.com")).toBeNull();
    const n = calls.length;
    expect(await icons.get("svg.example.com")).toBeNull();
    expect(calls.length).toBe(n); // the failure is remembered…
    now += 86_400_001;
    await icons.get("svg.example.com");
    expect(calls.length).toBeGreaterThan(n); // …for a day
  });

  test("a fetch that throws (blocked, timeout) is no icon, not an error", async () => {
    const icons = new SiteIcons({ fetch: async () => { throw new Error("blocked"); } });
    expect(await icons.get("x.example.com")).toBeNull();
  });

  test("hosts the user has met: in the steps of their own replies, matched exactly", () => {
    const steps = JSON.stringify({ v: 1, turns: [{ results: [{ view: { kind: "search", results: [{ url: "https://www.npr.org/x?y=1" }, { url: "https://en.wikipedia.org/wiki/A" }] } }] }] });
    expect(mentionsHost(steps, "www.npr.org")).toBe(true);
    expect(mentionsHost(steps, "en.wikipedia.org")).toBe(true);
    expect(mentionsHost(steps, "npr.org")).toBe(false);
    expect(mentionsHost(steps, "en.wikipedia.or")).toBe(false);

    const store = new Store(":memory:");
    const me = addUser(store);
    const chat = store.createChat(me.id, false, 60);
    store.insertMessage({ chat_id: chat.id, parent_id: null, role: "assistant", content: "", thinking: "", thinking_ms: null, status: "done", error: null, effort: null, usage: null, steps });
    expect(store.stepsMentioning(me.id, "www.npr.org").length).toBe(1);
    expect(store.stepsMentioning(me.id, "evil.example.com").length).toBe(0);
    expect(store.stepsMentioning(me.id, "en_wikipedia.org").length).toBe(0); // "_" is no wildcard
    expect(store.stepsMentioning("someone-else", "www.npr.org").length).toBe(0);
    store.close();
  });
});
