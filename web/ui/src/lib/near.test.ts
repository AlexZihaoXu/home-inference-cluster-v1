import { afterEach, expect, test } from "bun:test";
import { whenNear } from "./fill";

const g = globalThis as unknown as Record<string, unknown>;
const real = { IntersectionObserver: g.IntersectionObserver, document: g.document, getComputedStyle: g.getComputedStyle };
afterEach(() => void Object.assign(g, real));

type Told = Array<{ target: unknown; isIntersecting: boolean }>;
function observer(): (list: Told) => void {
  let tell!: (list: Told) => void;
  g.document = {};
  g.IntersectionObserver = class {
    constructor(fn: (list: Told) => void) { tell = fn; }
    observe() {}
    unobserve() {}
  };
  return (list) => tell(list);
}

// The page jumps to its end when it opens: the browser says "not in sight" and "in sight" in one go, and nothing after that.
test("something that comes into sight at once with being out of it counts", () => {
  const tell = observer();
  const el = { parentElement: null } as unknown as Element;
  let times = 0;
  whenNear(el, () => times++, 301);
  tell([{ target: el, isIntersecting: false }, { target: el, isIntersecting: true }]);
  expect(times).toBe(1);
  tell([{ target: el, isIntersecting: true }]);
  expect(times).toBe(1);
});

test("nobody is told once it's called off", () => {
  const tell = observer();
  const el = { parentElement: null } as unknown as Element;
  let times = 0;
  whenNear(el, () => times++, 302)();
  tell([{ target: el, isIntersecting: true }]);
  expect(times).toBe(0);
});
