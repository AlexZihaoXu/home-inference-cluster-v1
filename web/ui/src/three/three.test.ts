import { describe, expect, test } from "bun:test";
import { bundleThree } from "../../three-plugin";
import { ADDONS } from "./addons";
import { needs, prepare, readScript, resolve, standalone } from "./prepare";

const page = (...scripts: string[]) => `<!DOCTYPE html><html><head><title>x</title></head><body><canvas></canvas>${scripts.join("\n")}</body></html>`;
const module = (code: string) => `<script type="module">${code}</script>`;
const same = (html: string) => expect(prepare(html)).toEqual({ html, three: false, missing: [] });
/** The declarations a module gets for its imports. */
const head = (code: string) => /<script type="module">(const .*?;)/.exec(prepare(module(code)).html)?.[1];
/** Runs a prepared module with this as THREE. */
const run = (code: string, THREE: unknown) => {
  const body = /<script type="module">([\s\S]*)<\/script>/.exec(prepare(module(code)).html)![1]!;
  return new Function("globalThis", body)({ THREE });
};

describe("what an import or address means", () => {
  const three = ["three", "https://unpkg.com/three@0.160.0/build/three.module.js", "https://cdn.jsdelivr.net/npm/three@0.170/build/three.module.min.js", "https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js", "https://threejs.org/build/three.js", "https://cdn.skypack.dev/three", "https://esm.sh/three@0.160.0", "https://esm.sh/three@0.160.0?bundle", "https://cdn.jsdelivr.net/npm/three/+esm", "https://cdn.jsdelivr.net/npm/three@0.160.0/+esm", "//unpkg.com/three", "./three.module.js", "three.min.js", "three/build/three.module.js", "three/addons", "https://unpkg.com/three@0.160.0/build/three.core.min.js"];
  for (const s of three) test(s, () => expect(resolve(s)).toEqual({ kind: "three" }));
  const orbit = ["three/addons/controls/OrbitControls.js", "three/addons/controls/OrbitControls", "three/examples/jsm/controls/OrbitControls.js", "https://unpkg.com/three@0.160.0/examples/jsm/controls/OrbitControls.js?module", "https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/controls/OrbitControls.js", "https://esm.sh/three@0.160.0/examples/jsm/controls/OrbitControls", "https://threejs.org/examples/jsm/controls/OrbitControls.js", "./OrbitControls.js", "jsm/controls/OrbitControls.js"];
  for (const s of orbit) test(s, () => expect(resolve(s)).toEqual({ kind: "addon", name: "OrbitControls" }));
  test("what isn't there, by a name people know", () => {
    const name = (s: string) => (resolve(s) as { name?: string }).name;
    expect(name("three/addons/loaders/GLTFLoader.js")).toBe("GLTFLoader");
    expect(name("three/addons/libs/lil-gui.module.min.js")).toBe("lil-gui");
    expect(name("three/webgpu")).toBe("three/webgpu");
    expect(name("https://cdn.jsdelivr.net/npm/gsap@3.12.5/dist/gsap.min.js")).toBe("gsap");
    expect(name("https://cdnjs.cloudflare.com/ajax/libs/cannon.js/0.6.2/cannon.min.js")).toBe("cannon.js");
    expect(name("https://unpkg.com/@tweenjs/tween.js@23.1.1/dist/tween.esm.js")).toBe("@tweenjs/tween.js");
    expect(name("https://esm.sh/three-mesh-bvh")).toBe("three-mesh-bvh");
    expect(name("three-stdlib")).toBe("three-stdlib");
    expect(name("https://cdn.tailwindcss.com")).toBe("cdn.tailwindcss.com");
    expect(name("https://example.com/js/threejs-journey/app.js")).toBe("app");
    expect(name("./game.js")).toBe("game");
    expect(name("constructor")).toBe("constructor");
    expect(name("./constructor.js")).toBe("constructor");
  });
  test("names from an import map", () => {
    const names = { orbit: "https://unpkg.com/three@0.160.0/examples/jsm/controls/OrbitControls.js", "addons/": "https://unpkg.com/three@0.160.0/examples/jsm/", "lib/": "https://x.test/" };
    expect(resolve("orbit", names)).toEqual({ kind: "addon", name: "OrbitControls" });
    expect(resolve("addons/objects/Sky.js", names)).toEqual({ kind: "addon", name: "Sky" });
    expect(resolve("lib/foo.js", names)).toEqual({ kind: "missing", name: "foo" });
  });
});

describe("imports become declarations", () => {
  test("every form", () => {
    expect(head(`import * as THREE from "three";`)).toBe("const THREE=globalThis.THREE;");
    expect(head(`import * as THREE from 'https://unpkg.com/three@0.160.0/build/three.module.js'\n`)).toBe("const THREE=globalThis.THREE;");
    expect(head(`import THREE from "three";`)).toBe("const THREE=globalThis.THREE;");
    expect(head(`import { Scene, Mesh as M } from "three";`)).toBe("const Scene=globalThis.THREE.Scene,M=globalThis.THREE.Mesh;");
    expect(head(`import {\n  Scene, // the scene, "all"\n  /* and */ Mesh,\n} from "three";`)).toBe("const Scene=globalThis.THREE.Scene,Mesh=globalThis.THREE.Mesh;");
    expect(head(`import T, { Scene } from "three";`)).toBe("const T=globalThis.THREE,Scene=globalThis.THREE.Scene;");
    expect(head(`import OrbitControls from "three/addons/controls/OrbitControls.js";`)).toBe("const OrbitControls=globalThis.THREE.OrbitControls;");
    expect(head(`import * as BufferGeometryUtils from "three/addons/utils/BufferGeometryUtils.js";`)).toBe("const BufferGeometryUtils=globalThis.THREE.BufferGeometryUtils;");
    expect(head(`import { default as O } from "three/addons/controls/OrbitControls.js";`)).toBe("const O=globalThis.THREE.OrbitControls;");
  });
  test("minified", () => {
    expect(head(`import*as t from"three";import{OrbitControls as e}from"three/addons/controls/OrbitControls.js";const n=new t.Scene;`)).toBe("const t=globalThis.THREE,e=globalThis.THREE.OrbitControls;");
    expect(run(`import*as t from"three";import{Mesh as e}from"three";return[t.a,e]`, { a: 1, Mesh: 2 })).toEqual([1, 2]);
  });
  test("they work from anywhere in the script, and lines keep their numbers", () => {
    const code = `const a = 1;\nimport {\n  Scene\n} from "three";\nreturn [a, Scene];`;
    expect(run(code, { Scene: 5 })).toEqual([1, 5]);
    expect(prepare(module(code)).html.split("\n").length).toBe(module(code).split("\n").length);
  });
  test("import() and a side effect", () => {
    expect(prepare(module(`const T = await import("three"); import "three";`)).html).toBe(module(`const T = await Promise.resolve(globalThis.THREE); `));
  });
  test("a forgotten type=module", () => {
    const p = prepare(`<script>import * as THREE from "three"; go()</script>`);
    expect(p).toEqual({ html: `<script>const THREE=globalThis.THREE; go()</script>`, three: true, missing: [] });
  });
});

describe("a page", () => {
  test("a script from any address is ours, also with addons", () => {
    const p = prepare(page(`<script src="https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js"></script>`, `<script src='https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/controls/OrbitControls.js' defer></script>`, `<script>new THREE.Scene()</script>`));
    expect(p.three).toBe(true);
    expect(p.missing).toEqual([]);
    expect(p.html).not.toContain("src=");
    expect(p.html).toContain("<script>new THREE.Scene()</script>");
  });
  test("an import map with several modules and a plain script", () => {
    const map = `<script type="importmap">{"imports":{"three":"https://unpkg.com/three@0.160.0/build/three.module.js","three/addons/":"https://unpkg.com/three@0.160.0/examples/jsm/"}}</script>`;
    const p = prepare(page(map, module(`import * as THREE from "three"; window.s = new THREE.Scene();`), `<script>var plain = 1;</script>`, module(`import { OrbitControls } from "three/addons/controls/OrbitControls.js"; f(OrbitControls);`)));
    expect(p.three).toBe(true);
    expect(p.missing).toEqual([]);
    expect(p.html).toContain(map);
    expect(p.html).toContain("var plain = 1;");
    expect(p.html).toContain("const OrbitControls=globalThis.THREE.OrbitControls; f(OrbitControls);");
  });
  test("THREE without any import", () => {
    for (const c of ["const s = new THREE.Scene();", "const { Scene } = THREE;", "const { Scene } = window.THREE;", "new THREE\n  .Scene()", "const T = THREE", "if (typeof THREE === 'undefined') no();", "`${new THREE.Color()}`", "/[\"'`]/.test(x); new THREE.Color()", "a = b / c; new THREE.Color(); d = 1 / 2"]) {
      const html = page(`<script>${c}</script>`);
      expect([c, prepare(html)]).toEqual([c, { html, three: true, missing: [] }]);
    }
  });
  test("text that only mentions it is left alone", () => {
    for (const c of [`const s = "import * as THREE from 'three'";`, `// import { Scene } from "three"\n/* new THREE.Scene() */ go();`, "const t = `import * as THREE from \"three\"; new THREE.Scene()`;", "const ONE = 1, TWO = 2, THREE = 3; x = THREE; y = THREE.toFixed();", "const THREE = 3; f(THREE.valueOf());", "const n = { THREE: 3 }; n.THREE.toFixed();", "const r = /import x from \"three\"; THREE.Scene/;", "x.import(1); important = three; const three3 = 1;", "log('it\\'s THREE.Scene');", "import.meta.url;"]) same(page(`<script>${c}</script>`));
    same(page("<p>Import three apples. THREE.</p>"));
    same(page(`<!-- <script src="https://unpkg.com/three"></script> -->`, `<textarea><script>import "three"</script></textarea>`, `<script type="application/json">{"a":"THREE.Scene"}</script>`));
    same("<p>import a script src=three</p>");
  });
  test("what isn't there is named, and stops only the script that needs it", () => {
    const p = prepare(page(module(`import * as THREE from "three";\nimport { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";\nimport gsap from "https://cdn.skypack.dev/gsap";`), `<script>ok()</script>`));
    expect(p.missing).toEqual(["GLTFLoader", "gsap"]);
    expect(p.html).toContain(`<script type="module">throw new Error("This needs GLTFLoader and gsap, which can't be loaded here.");</script>`);
    expect(p.html).toContain("<script>ok()</script>");
    expect(prepare(page(`<script src="https://cdn.jsdelivr.net/npm/chart.js"></script>`))).toMatchObject({ three: false, missing: ["chart.js"] });
    expect(needs(["a"])).toBe("This needs a, which can't be loaded here.");
    // A name can't get out of the script.
    expect(prepare(page(module(`import x from "./</b><b>.js"`))).html).not.toContain("<b>");
  });
  test("a long page without it costs next to nothing, a long one with it little", () => {
    const filler = "const a = [1, 2, 3].map((x) => x / 2); // it's a line\n".repeat(4500);
    let t = performance.now();
    same(page(`<script>${filler}</script>`));
    expect(performance.now() - t).toBeLessThan(250);
    t = performance.now();
    expect(prepare(page(`<script>${filler}new THREE.Scene()</script>`)).three).toBe(true);
    expect(performance.now() - t).toBeLessThan(800);
    t = performance.now();
    for (const bad of ["<script", "import ", "import {", "<style ", "`${", "/*", "THREE ", "import {a /*"]) prepare(page(module("import 'three';" + bad.repeat(3000))));
    expect(performance.now() - t).toBeLessThan(4000);
  });
});

describe("a downloaded page", () => {
  const lib = async () => "LIB $& $1";
  test("holds the library before its first script", async () => {
    const html = page(`<script src="https://unpkg.com/three"></script>`, `<script>new THREE.Scene()</script>`);
    expect(await standalone(html, lib)).toBe(page(`<script>LIB $& $1</script>\n`, `<script>new THREE.Scene()</script>`));
  });
  test("leaves what we don't have as it was: it may load there", async () => {
    const out = await standalone(page(module(`import * as THREE from "three"; import gsap from "https://esm.sh/gsap";`)), lib);
    expect(out).toContain(`const THREE=globalThis.THREE;`);
    expect(out).toContain(`import gsap from "https://esm.sh/gsap";`);
  });
  test("without Three.js is the same text, and nothing is loaded", async () => {
    const html = page(`<script src="https://unpkg.com/gsap"></script>`);
    expect(await standalone(html, () => Promise.reject(new Error("loaded")))).toBe(html);
  });
});

test("the script: one classic piece with its licence, and everything the list promises", async () => {
  const code = await bundleThree();
  expect(code).toStartWith("/*! Three.js 0.187.0");
  expect(code).toContain("Permission is hereby granted, free of charge");
  expect(code).not.toMatch(/<\/script|<!--/i);
  expect(code).not.toMatch(/\beval\(|new Function|new Worker|XMLHttpRequest|WebSocket|sendBeacon/);
  expect(code.length).toBeLessThan(1_100_000);
  const el = () => ({ style: {}, setAttribute() {}, append() {}, addEventListener() {} });
  const g: Record<string, any> = {};
  const win = { addEventListener() {}, document: { createElement: el, createElementNS: el }, navigator: { userAgent: "" } };
  new Function("globalThis", "self", "top", "window", "document", "navigator", "addEventListener", code)(g, win, win, win, win.document, win.navigator, () => {});
  for (const n of [...Object.values(ADDONS).flat(), "Scene", "WebGLRenderer", "Mesh", "mergeBufferGeometries"]) expect([n, typeof g.THREE[n]]).toEqual([n, n === "BufferGeometryUtils" ? "object" : "function"]);
  expect(g.THREE.REVISION).toBe("187");
}, 60_000);
