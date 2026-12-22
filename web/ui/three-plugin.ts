// Three.js for the pages the model writes: src/three/lib.js as one classic script of its own, /assets/three-<hash>.js,
// cached like the other assets. The app never runs it; it only reads the text when a page needs it (src/three/source.ts
// has the address as __THREE_URL__).

import { build, type Plugin } from "vite";

/** Bun reads files with fetch too. */
const read = async (path: string) => (await fetch(new URL(path, import.meta.url))).text();

/** The script, with the licence on top. three.test.ts runs this too. */
export async function bundleThree(): Promise<string> {
  const out = await build({
    configFile: false,
    logLevel: "warn",
    publicDir: false,
    build: { write: false, lib: { entry: decodeURIComponent(new URL("./src/three/lib.js", import.meta.url).pathname), formats: ["iife"], name: "threeLib" } },
  });
  const chunks = (Array.isArray(out) ? out : [out]).flatMap((o) => ("output" in o ? o.output : [])).filter((c) => c.type === "chunk");
  if (chunks.length !== 1 || chunks[0]!.imports.length) throw new Error("three: expected one chunk that needs nothing else");
  const { version } = JSON.parse(await read("./node_modules/three/package.json")) as { version: string };
  const licence = (await read("./node_modules/three/LICENSE")).trim();
  const code = `/*! Three.js ${version} with some of its addons, https://threejs.org\n\n${licence}\n*/\n${chunks[0]!.code}`;
  // In a downloaded page it stands inside a <script> element, which either of these would end or upset.
  if (/<\/script|<!--/i.test(code)) throw new Error("three: the code can't stand inside a page");
  return code;
}

export function three(): Plugin {
  let code = "";
  let file = "";
  return {
    name: "three",
    async config() {
      code = await bundleThree();
      const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code)));
      file = `assets/three-${[...hash.slice(0, 5)].map((b) => b.toString(16).padStart(2, "0")).join("")}.js`;
      return { define: { __THREE_URL__: JSON.stringify(`/${file}`) } };
    },
    configureServer(server) {
      server.middlewares.use(`/${file}`, (_req, res) => {
        res.setHeader("Content-Type", "text/javascript; charset=utf-8");
        res.end(code);
      });
    },
    generateBundle() {
      this.emitFile({ type: "asset", fileName: file, source: code });
    },
  };
}
