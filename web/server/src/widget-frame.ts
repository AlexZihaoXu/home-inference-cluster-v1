// The page an app widget runs in (INF-5): /widget-frame. It's the same for everyone and holds nothing;
// the app's HTML arrives by message from our own page, the only one that may frame it. An .html file of a chat
// (INF-6) runs in it too, as a page of its own: `page` in the first message, only a matter of looks.
//
// The headers are the lock: no origin (sandbox without allow-same-origin) and no source of any kind from
// a network. Scripts need the nonce of this one response, which only the script below knows: it runs the
// app's own scripts with it. So a frame that the app makes inside its own (srcdoc, javascript:) can't
// run any code, and with that WebRTC is out of reach: no CSP covers it, the script below takes it away
// from this window, but a new frame would bring its own.
//
// Three.js (ui/src/three/): the frame can't load it either. Our page sends its text along in the first message (`lib`),
// and it runs like one of the app's own scripts, before them.
//
// Capturing the mouse (allow-pointer-lock) is the one thing the sandbox lets it do besides running scripts: a first-person game
// can't be played without. It gives the page nothing but movements over itself, begins only after a click, and Escape ends it.
//
// Two policies, and everything must pass both: a module that a script with the nonce imports has the
// nonce as well, from any address. The second policy knows no nonce and no address, only inline code.

export const FRAME_INLINE_ONLY = "script-src 'unsafe-inline'";
export const frameCsp = (nonce: string) => [
  "sandbox allow-scripts allow-pointer-lock",
  "default-src 'none'",
  `script-src 'nonce-${nonce}'`,
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "media-src data: blob:",
  "font-src data:",
  "connect-src 'none'",
  "frame-src 'none'",
  "worker-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-ancestors 'self'",
].join("; ");

/** Controls take their colours from where they are, so they can be read on an app's own background too. */
const STYLE = `
:root{--vh:6.4px}
*,*::before,*::after{box-sizing:border-box}
html{overflow:auto;scrollbar-width:thin;scrollbar-color:var(--border) transparent}
body{margin:0;padding:12px 16px 24px;display:flow-root;color:var(--text);font:15px/1.55 var(--font);overflow-wrap:break-word;-webkit-text-size-adjust:100%}
h1,h2,h3{margin:0 0 .5em;line-height:1.3;font-weight:600}h1{font-size:22px}h2{font-size:18px}h3{font-size:16px}
p{margin:0 0 .75em}canvas,svg,img{max-width:100%}canvas{display:block;touch-action:none}
button,input,select,textarea{font:inherit;color:inherit;background:transparent;border:1px solid color-mix(in srgb,currentColor 26%,transparent);max-width:100%}
button{font-size:14px;border-radius:999px;padding:7px 15px;cursor:pointer;touch-action:manipulation}
button:hover:not(:disabled){background:color-mix(in srgb,currentColor 9%,transparent)}button:disabled{opacity:.5;cursor:default}
button.primary,button.primary:hover:not(:disabled){background:var(--accent);border-color:transparent;color:var(--accent-text)}
input,select,textarea{border-radius:10px;padding:7px 11px}
option{color:CanvasText;background:Canvas}
input[type=range],input[type=checkbox],input[type=radio]{padding:0;accent-color:var(--accent)}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation-duration:.01ms!important;transition-duration:.01ms!important}}
`;

const SCRIPT = `
(() => {
  const up = parent, send = (m) => up.postMessage(m, "*");
  const root = document.documentElement, me = document.currentScript, nonce = me.nonce;
  me.remove();
  const fix = (o, k, d) => { try { Object.defineProperty(o, k, { configurable: false, ...d }); } catch {} };

  // ---- what the headers can't do ----
  // The nonce stays here: it can't be read from a script while it runs, nor from a violation report.
  for (const T of ["HTMLElement", "SVGElement", "MathMLElement"]) if (window[T]) {
    const own = Object.getOwnPropertyDescriptor(window[T].prototype, "nonce");
    if (T === "HTMLElement") var setNonce = own.set;
    fix(window[T].prototype, "nonce", { get: () => "", set() {} });
  }
  fix(window, "ReportingObserver", { value: undefined });
  fix(SecurityPolicyViolationEvent.prototype, "originalPolicy", { get: () => "" });
  addEventListener("securitypolicyviolation", (e) => e.stopImmediatePropagation(), true);
  // Ways out that no CSP directive covers.
  for (const k of ["RTCPeerConnection", "webkitRTCPeerConnection", "mozRTCPeerConnection", "RTCDataChannel", "RTCIceTransport", "RTCIceGatherer", "WebTransport", "WebSocketStream", "PaymentRequest", "SpeechRecognition", "webkitSpeechRecognition"]) fix(window, k, { value: undefined });
  for (const [k, v] of [["alert"], ["confirm", true], ["prompt", null], ["open", null], ["print"]]) window[k] = () => v;

  // ---- running the app's code ----
  const make = document.createElement.bind(document);
  /** Runs code as a script of this page. */
  const run = (code, type, at) => {
    const s = make("script");
    // Modules run a little later, but one after the other.
    if (type === "module") { s.type = "module"; s.async = false; }
    s.textContent = code;
    setNonce.call(s, nonce);
    at ? at.replaceWith(s) : (document.head.append(s), s.remove());
  };
  // onclick="…" isn't allowed by the CSP: such code becomes a function, called the way the browser would.
  const wired = new WeakMap(), holder = Symbol(), kept = new Map();
  fix(window, holder, { value: kept });
  let n = 0;
  const compile = (code) => {
    let f = kept.get(code);
    if (!f) {
      const id = "w" + n++;
      window[id] = undefined;
      run("window." + id + "=function(event){" + code + "\\n}");
      f = window[id];
      delete window[id];
      if (typeof f === "function") { if (kept.size > 500) kept.clear(); kept.set(code, f); }
    }
    return typeof f === "function" ? f : null;
  };
  const wire = (el, name, code) => {
    const type = name.slice(2).toLowerCase();
    let m = wired.get(el);
    if (!m) wired.set(el, (m = {}));
    if (m[type]?.code === code) return;
    if (m[type]) el.removeEventListener(type, m[type].on);
    delete m[type];
    if (code === null || !code.trim()) return;
    if (type === "keydown" || type === "keyup") keys = true;
    const on = function (e) {
      const f = compile(code);
      if (f && f.call(el, e) === false) e.preventDefault();
    };
    m[type] = { code, on };
    // <body onload>, <body onkeydown>: the window's.
    (el === document.body && /^(load|resize|message|error|blur|focus|scroll)$/.test(type) ? window : el).addEventListener(type, on);
  };
  const wireAll = (top) => {
    for (const el of [top, ...(top.querySelectorAll?.("*") ?? [])]) if (el.attributes) for (const a of [...el.attributes]) if (/^on/i.test(a.name)) wire(el, a.name, a.value);
  };
  // Set from code: the same, at once (parsed apart from the page, so nothing is reported as blocked).
  const proto = Element.prototype, inner = Object.getOwnPropertyDescriptor(proto, "innerHTML"), handler = /\\son\\w+\\s*=/i;
  const parse = (html) => { const t = make("template"); inner.set.call(t, html); const c = document.adoptNode(t.content); wireAll(c); return c; };
  Object.defineProperty(proto, "innerHTML", { configurable: true, enumerable: true, get: inner.get, set(html) {
    html = String(html);
    if (this instanceof HTMLElement && this.localName !== "template" && handler.test(html)) this.replaceChildren(parse(html));
    else inner.set.call(this, html);
  } });
  const insert = proto.insertAdjacentHTML;
  proto.insertAdjacentHTML = function (where, html) {
    const how = { beforebegin: "before", afterbegin: "prepend", beforeend: "append", afterend: "after" }[String(where).toLowerCase()];
    how && this instanceof HTMLElement && handler.test(html) ? this[how](parse(String(html))) : insert.call(this, where, html);
  };
  const setAttribute = proto.setAttribute;
  proto.setAttribute = function (k, v) { /^on/i.test(k) ? wire(this, String(k), String(v)) : setAttribute.call(this, k, v); };
  // Frames inside: nothing in them could run or load; they'd only be empty boxes.
  const FRAMES = "iframe,frame,object,embed,portal,fencedframe";
  new MutationObserver((list) => {
    for (const r of list) {
      if (r.type === "attributes") { if (/^on/i.test(r.attributeName)) wire(r.target, r.attributeName, r.target.getAttribute(r.attributeName)); continue; }
      for (const el of r.addedNodes) if (el.nodeType === 1) {
        if (el.matches(FRAMES)) el.remove();
        else { for (const f of el.querySelectorAll(FRAMES)) f.remove(); wireAll(el); }
      }
    }
  }).observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["onclick", "onchange", "oninput", "onsubmit", "onkeydown", "onkeyup", "onpointerdown", "onpointerup", "onmousedown", "onmouseup", "ontouchstart", "ontouchend"] });

  // ---- comfort ----
  // Storage: this page has no origin, so the browser's own would throw. Small values are kept by the chat.
  let data = Object.create(null), timer = 0;
  const save = () => { timer ||= setTimeout(() => { timer = 0; send({ w: "save", data: { ...data } }); }, 300); };
  const storage = (keep) => {
    const own = Object.create(null), get = () => keep ? data : own;
    return {
      getItem: (k) => { const v = get()[String(k)]; return v === undefined ? null : v; },
      setItem: (k, v) => { get()[String(k)] = String(v); keep && save(); },
      removeItem: (k) => { delete get()[String(k)]; keep && save(); },
      clear: () => { for (const k in get()) delete get()[k]; keep && save(); },
      key: (i) => Object.keys(get())[i] ?? null, get length() { return Object.keys(get()).length; },
    };
  };
  for (const [k, keep] of [["localStorage", true], ["sessionStorage", false]]) Object.defineProperty(window, k, { value: storage(keep), configurable: true });

  window.ask = (text) => { if (navigator.userActivation?.isActive ?? true) send({ w: "ask", text: String(text) }); };

  // Never takes the focus (or the page's scroll position) before the reader has used it.
  const focus = HTMLElement.prototype.focus;
  HTMLElement.prototype.focus = function (o) { if (navigator.userActivation?.hasBeenActive ?? true) focus.call(this, { ...o, preventScroll: true }); };
  const into = proto.scrollIntoView;
  proto.scrollIntoView = function (o) { if (root.scrollHeight > innerHeight + 1) into.call(this, o); };

  // Keys an app listens for don't scroll the chat as well.
  let keys = false;
  const add = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function (type, ...rest) { if (type === "keydown" || type === "keyup") keys = true; return add.call(this, type, ...rest); };
  add.call(window, "keydown", (e) => {
    if (e.key === "Escape") send({ w: "escape" });
    const el = e.target instanceof Element ? e.target : null;
    if (el?.closest("input,textarea,select,[contenteditable]")) return;
    if (!(keys || document.onkeydown || window.onkeydown || document.body.onkeydown)) return;
    if (/^(Arrow(Up|Down|Left|Right)|PageUp|PageDown|Home|End)$/.test(e.key) || (e.key === " " && !el?.closest("button,summary,a"))) e.preventDefault();
  });

  // The sandbox stops forms before their submit event; apps use it for "Enter" and their buttons.
  const submit = (form, by) => {
    if (form && (form.noValidate || form.reportValidity())) form.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true, submitter: by ?? null }));
  };
  HTMLFormElement.prototype.requestSubmit = function (by) { submit(this, by); };
  HTMLFormElement.prototype.submit = () => {};
  // A link to somewhere else would only break the frame: nothing outside can load in it.
  add.call(window, "click", (e) => {
    const a = e.target instanceof Element ? e.target.closest("a[href],area[href]") : null;
    if (a && !(a.getAttribute("href") ?? "").startsWith("#")) e.preventDefault();
  });
  // Files dropped here: the browser would leave the app to show them.
  for (const type of ["dragover", "drop"]) add.call(window, type, (e) => { if (!e.defaultPrevented && e.dataTransfer?.types.includes("Files")) { e.preventDefault(); e.dataTransfer.dropEffect = "none"; } });
  add.call(window, "click", (e) => {
    const by = e.target instanceof Element ? e.target.closest("button,input") : null;
    if (!by?.form || by.type !== "submit" || e.defaultPrevented) return;
    e.preventDefault();
    submit(by.form, by);
  });
  add.call(window, "keydown", (e) => {
    const el = e.target;
    // With a submit button the browser clicks it on Enter.
    if (e.key === "Enter" && !e.defaultPrevented && !e.isComposing && el instanceof HTMLInputElement && el.form && !el.form.querySelector("button:not([type]),[type=submit]")) submit(el.form);
  });

  let bad = 0;
  const error = (m) => { if (bad++ < 3) send({ w: "error", message: String(m) }); };
  add.call(window, "error", (e) => { if (e.message) error(e.message); });
  add.call(window, "unhandledrejection", (e) => error(e.reason?.message ?? e.reason));

  const theme = (t) => {
    for (const [k, v] of Object.entries(t.vars)) root.style.setProperty(k, v);
    root.style.colorScheme = t.dark ? "dark" : "light";
    root.classList.toggle("dark", t.dark);
    window.dispatchEvent(new Event("themechange"));
  };
  // A file looks here as it would in any browser: without our styles and colors, and on a solid ground.
  let ground = null;
  const asPage = () => {
    document.querySelector("style").textContent = "html{scrollbar-width:thin}";
    ground = make("style");
    ground.textContent = "html{background:Canvas;color:CanvasText}";
    document.head.append(ground);
  };
  const setGround = () => {
    const bare = (el) => { const c = getComputedStyle(el); return c.backgroundImage === "none" && /^(transparent|rgba\\(0, 0, 0, 0\\))$/.test(c.backgroundColor); };
    ground.disabled = true;
    ground.disabled = !(bare(root) && bare(document.body));
  };

  let sent = -1;
  const size = () => {
    const b = document.body, r = b.getBoundingClientRect(), c = getComputedStyle(b);
    const h = Math.ceil(Math.max(r.height, b.scrollHeight) + (parseFloat(c.marginTop) || 0) + (parseFloat(c.marginBottom) || 0));
    if (h !== sent) send({ w: "height", h: (sent = h) });
  };

  const start = (m) => {
    data = Object.assign(Object.create(null), m.saved);
    m.page ? asPage() : theme(m.theme);
    // Read as a document of its own, then put in place; its scripts are made anew, one by one, to run.
    const doc = new DOMParser().parseFromString(m.html, "text/html");
    for (const el of doc.querySelectorAll("base,meta,link," + FRAMES)) el.remove();
    for (const el of doc.querySelectorAll("[autofocus]")) el.removeAttribute("autofocus");
    for (const a of doc.documentElement.attributes) if (a.name !== "style" && !/^on/i.test(a.name)) setAttribute.call(root, a.name, a.value);
    for (const a of doc.body.attributes) /^on/i.test(a.name) ? wire(document.body, a.name, a.value) : setAttribute.call(document.body, a.name, a.value);
    const scripts = [...doc.querySelectorAll("script")].filter((s) => !s.type || /javascript|module/.test(s.type));
    if (m.lib && !m.page) {
      // 3D scenes are usually made as large as the window. Here the window is as high as what's in it, so it would
      // grow for ever: it counts as 100 "vh", which stand for a fixed height too, and there is no space beside it.
      if (/\\binnerHeight\\b/.test(m.html)) Object.defineProperty(window, "innerHeight", { configurable: true, get: () => 640 });
      if (/\\binnerWidth\\b/.test(m.html)) {
        const flush = make("style");
        flush.textContent = "body{padding:0 0 24px}"; // the buttons under it reach in
        document.head.append(flush);
      }
    }
    document.head.append(...doc.head.childNodes);
    document.body.replaceChildren(...doc.body.childNodes);
    wireAll(document.body);
    if (ground) {
      setGround();
      for (const el of [root, document.body]) new MutationObserver(setGround).observe(el, { attributes: true });
      new MutationObserver(setGround).observe(document.head, { childList: true });
    }
    new ResizeObserver(size).observe(document.body);
    new MutationObserver(size).observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true });
    if (m.lib) run(m.lib);
    // One that can't be read doesn't stop the next.
    for (const old of scripts) try { run(old.textContent, old.type, old); } catch (e) { error(e.message); }
    const done = () => {
      // What usually happens once the scripts of a page have run.
      document.dispatchEvent(new Event("DOMContentLoaded", { bubbles: true }));
      window.dispatchEvent(new Event("load"));
      size();
      // Not on an animation frame: those wait while the frame is out of view.
      setTimeout(() => { size(); send({ w: "loaded" }); }, 30);
    };
    if (!scripts.some((s) => s.type === "module")) return done();
    // A module at the end of the line: it runs after the others.
    const id = "w" + n++, last = make("script");
    window[id] = () => { delete window[id]; done(); };
    document.head.append(last);
    run("window." + id + "()", "module", last);
  };
  let started = false;
  add.call(window, "message", (e) => {
    if (e.source !== up || !e.data) return;
    e.stopImmediatePropagation();
    const m = e.data;
    if (m.w === "init" && !started) { started = true; start(m); }
    else if (m.w === "theme" && !ground) theme(m.theme);
    else if (m.w === "ping") send({ w: "pong", n: m.n });
  });
  send({ w: "ready" });
})();
`;

const page = (nonce: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Widget</title><style>${STYLE}</style></head>
<body><script nonce="${nonce}">${SCRIPT}</script></body></html>
`;

export function frameResponse(): Response {
  const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(18))).toString("base64");
  return new Response(page(nonce), {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": `${frameCsp(nonce)}, ${FRAME_INLINE_ONLY}`,
      "Cache-Control": "no-store",
      "X-DNS-Prefetch-Control": "off",
      "Permissions-Policy": "camera=(), microphone=(), geolocation=(), display-capture=(), usb=(), serial=(), hid=(), payment=(), clipboard-read=(), clipboard-write=()",
    },
  });
}
