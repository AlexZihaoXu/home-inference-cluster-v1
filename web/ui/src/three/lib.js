// Three.js as one classic script for the pages the model writes: `THREE` with the addons on it (addons.ts names them).
// It runs inside the locked frame (widget-frame.ts) or in a downloaded page, never in the app itself. Built into a file
// of its own by three-plugin.ts. What this adds to the library: messages instead of an empty page when WebGL isn't
// there, a limit for very fine phone screens, and a stand-in for the mouse capture that the frame doesn't allow.

import * as core from "three";
import { DragControls } from "three/addons/controls/DragControls.js";
import { FirstPersonControls } from "three/addons/controls/FirstPersonControls.js";
import { FlyControls } from "three/addons/controls/FlyControls.js";
import { MapControls } from "three/addons/controls/MapControls.js";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { PointerLockControls } from "three/addons/controls/PointerLockControls.js";
import { TrackballControls } from "three/addons/controls/TrackballControls.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { ConvexGeometry } from "three/addons/geometries/ConvexGeometry.js";
import { ParametricGeometry } from "three/addons/geometries/ParametricGeometry.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { ImprovedNoise } from "three/addons/math/ImprovedNoise.js";
import { SimplexNoise } from "three/addons/math/SimplexNoise.js";
import { Reflector } from "three/addons/objects/Reflector.js";
import { Sky } from "three/addons/objects/Sky.js";
import { Water } from "three/addons/objects/Water.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { FullScreenQuad, Pass } from "three/addons/postprocessing/Pass.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { CSS2DObject, CSS2DRenderer } from "three/addons/renderers/CSS2DRenderer.js";
import * as BufferGeometryUtils from "three/addons/utils/BufferGeometryUtils.js";

// ---- messages ----

const NO_WEBGL = "The 3D view can't be shown: this browser has no WebGL, or it's switched off.";
const LOST = "The 3D view stopped: the browser took its graphics memory back. Start it again to go on.";

let note = null;
function say(text) {
  hush();
  note = document.createElement("div");
  note.setAttribute("role", "alert");
  note.style.cssText = "all:initial;position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:24px;pointer-events:none";
  const box = document.createElement("div");
  box.style.cssText = "all:initial;max-width:340px;padding:12px 18px;border-radius:14px;background:#262626;color:#fafafa;font:15px/1.5 system-ui,sans-serif;text-align:center";
  box.textContent = text;
  note.append(box);
  (document.body ?? document.documentElement).append(note);
}
function hush() {
  note?.remove();
  note = null;
}

// A page that has an answer of its own to missing WebGL catches this; only when nobody did, the message shows.
let failure = null;
addEventListener("error", (e) => { if (failure && e.error === failure) say(NO_WEBGL); });
addEventListener("unhandledrejection", (e) => { if (failure && e.reason === failure) say(NO_WEBGL); });

// ---- the renderer ----

/** Finer than this can't be seen on a phone, but costs more than twice the work (3 x 3 pixels instead of 2 x 2). */
const FINEST = 2;

class WebGLRenderer extends core.WebGLRenderer {
  constructor(parameters) {
    try {
      super(parameters);
    } catch (e) {
      failure = e;
      throw e;
    }
    // The original makes its methods in the constructor, so they're replaced here and not in the class.
    const { setPixelRatio, forceContextLoss } = this;
    // Only "as fine as the screen" is limited; a number the page chose itself stays.
    this.setPixelRatio = (ratio) => setPixelRatio.call(this, ratio === devicePixelRatio && matchMedia("(pointer: coarse)").matches ? Math.min(ratio, FINEST) : ratio);
    let wanted = false;
    this.forceContextLoss = () => {
      wanted = true;
      forceContextLoss.call(this);
    };
    let timer = 0;
    this.domElement.addEventListener("webglcontextlost", () => {
      // It often comes back at once.
      if (!wanted) timer = setTimeout(say, 800, LOST);
    });
    this.domElement.addEventListener("webglcontextrestored", () => {
      clearTimeout(timer);
      hush();
    });
  }
}

globalThis.THREE = {
  ...core,
  ...BufferGeometryUtils,
  // Their names until 2023, which many examples still use.
  mergeBufferGeometries: BufferGeometryUtils.mergeGeometries,
  mergeBufferAttributes: BufferGeometryUtils.mergeAttributes,
  BufferGeometryUtils,
  WebGLRenderer,
  DragControls, FirstPersonControls, FlyControls, MapControls, OrbitControls, PointerLockControls, TrackballControls, TransformControls,
  ConvexGeometry, ParametricGeometry, RoundedBoxGeometry,
  EffectComposer, FullScreenQuad, OutputPass, Pass, RenderPass, ShaderPass, UnrealBloomPass,
  RoomEnvironment, Reflector, Sky, Water, CSS2DObject, CSS2DRenderer, ImprovedNoise, SimplexNoise,
};

// ---- capturing the mouse ----
// With a mouse the browser does it. Without one (a phone) it refuses, and a first-person game would wait forever for the
// capture to begin. There it begins in name only: the page is told so, and near an edge the view goes on turning. Escape
// ends it, as usual.
if (self !== top && self.origin === "null" && !(Element.prototype.requestPointerLock && matchMedia("(any-pointer: fine)").matches)) {
  const EDGE = 40;
  const STEP = 9;
  const hide = document.createElement("style");
  hide.textContent = "*{cursor:none!important}";
  let held = null;
  let at = null;
  const hold = (el) => {
    if (held === el) return;
    held = el;
    at = null;
    el ? document.head.append(hide) : hide.remove();
    setTimeout(() => document.dispatchEvent(new Event("pointerlockchange")));
    if (el) requestAnimationFrame(turn);
  };
  const turn = () => {
    if (!held) return;
    const x = !at ? 0 : at.x < EDGE ? -STEP : at.x > innerWidth - EDGE ? STEP : 0;
    if (x) at.on.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: at.x, clientY: at.y, movementX: x, movementY: 0 }));
    requestAnimationFrame(turn);
  };
  Object.defineProperty(document, "pointerLockElement", { configurable: true, get: () => held });
  Element.prototype.requestPointerLock = async function () { hold(this); };
  Document.prototype.exitPointerLock = () => hold(null);
  addEventListener("mousemove", (e) => { if (held && e.isTrusted) at = { x: e.clientX, y: e.clientY, on: e.target }; }, true);
  document.documentElement.addEventListener("mouseleave", () => { at = null; });
  addEventListener("keydown", (e) => { if (e.key === "Escape") hold(null); }, true);
}
