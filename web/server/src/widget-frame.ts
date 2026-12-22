// The page an app widget runs in (INF-5): /widget-frame. It's the same for everyone and holds nothing;
// the app's HTML arrives by message from our own page, the only one that may frame it.
//
// The headers are the lock: no origin (sandbox without allow-same-origin), inline code only, and no
// source of any kind from a network. The script below is for comfort (sizing, theme, storage that
// lasts, keys that don't scroll the chat), except where it takes away what CSP doesn't cover (WebRTC).

export const FRAME_CSP = [
  "sandbox allow-scripts",
  "default-src 'none'",
  "script-src 'unsafe-inline'",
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

const STYLE = `
:root{--vh:6.4px}
*,*::before,*::after{box-sizing:border-box}
html{overflow:auto;scrollbar-width:thin;scrollbar-color:var(--border) transparent}
body{margin:0;padding:12px 16px 24px;display:flow-root;color:var(--text);font:15px/1.55 var(--font);overflow-wrap:break-word;-webkit-text-size-adjust:100%}
h1,h2,h3{margin:0 0 .5em;line-height:1.3;font-weight:600}h1{font-size:22px}h2{font-size:18px}h3{font-size:16px}
p{margin:0 0 .75em}canvas,svg,img{max-width:100%}canvas{display:block;touch-action:none}
button{font:inherit;font-size:14px;color:var(--text);background:transparent;border:1px solid var(--border);border-radius:999px;padding:7px 15px;cursor:pointer;touch-action:manipulation}
button:hover{background:var(--soft)}button:disabled{opacity:.5;cursor:default}
button.primary{background:var(--accent);border-color:transparent;color:var(--accent-text)}
input,select,textarea{font:inherit;color:var(--text);background:var(--card);border:1px solid var(--border);border-radius:10px;padding:7px 11px;max-width:100%}
input[type=range],input[type=checkbox],input[type=radio]{padding:0;accent-color:var(--accent)}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation-duration:.01ms!important;transition-duration:.01ms!important}}
`;

const SCRIPT = `
(() => {
  const up = parent, send = (m) => up.postMessage(m, "*");
  const gone = (o, k) => { try { Object.defineProperty(o, k, { value: undefined, writable: false, configurable: false }); } catch {} };
  for (const k of ["RTCPeerConnection", "webkitRTCPeerConnection", "RTCDataChannel", "RTCIceTransport", "WebTransport", "WebSocketStream"]) gone(window, k);
  const quiet = (k, v) => { try { window[k] = () => v; } catch {} };
  quiet("alert"); quiet("confirm", true); quiet("prompt", null); quiet("open", null); quiet("print");

  // Storage: this page has no origin, so the browser's own would throw. Small values are kept by the chat.
  let data = Object.create(null), timer = 0;
  const save = () => { timer ||= setTimeout(() => { timer = 0; send({ w: "save", data: { ...data } }); }, 300); };
  const storage = (keep) => {
    const get = () => keep ? data : own, own = Object.create(null);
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
  const into = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function (o) { if (document.documentElement.scrollHeight > innerHeight + 1) into.call(this, o); };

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

  let bad = 0;
  const error = (m) => { if (bad++ < 3) send({ w: "error", message: String(m) }); };
  add.call(window, "error", (e) => { if (e.message) error(e.message); });
  add.call(window, "unhandledrejection", (e) => error(e.reason?.message ?? e.reason));

  const root = document.documentElement;
  const theme = (t) => {
    for (const [k, v] of Object.entries(t.vars)) root.style.setProperty(k, v);
    root.style.colorScheme = t.dark ? "dark" : "light";
    root.classList.toggle("dark", t.dark);
    window.dispatchEvent(new Event("themechange"));
  };
  let sent = -1;
  const size = () => {
    const b = document.body, r = b.getBoundingClientRect();
    const h = Math.ceil(Math.max(r.height, b.scrollHeight) + (parseFloat(getComputedStyle(b).marginTop) || 0) + (parseFloat(getComputedStyle(b).marginBottom) || 0));
    if (Math.abs(h - sent) > 0) send({ w: "height", h: (sent = h) });
  };

  const start = (m) => {
    data = Object.assign(Object.create(null), m.saved);
    theme(m.theme);
    // Read as a document, then put in place; scripts only run when they're made anew, one by one.
    const doc = new DOMParser().parseFromString(m.html, "text/html");
    for (const el of doc.querySelectorAll("base,meta,link,iframe,object,embed,frame,portal,fencedframe")) el.remove();
    for (const el of doc.querySelectorAll("[autofocus]")) el.removeAttribute("autofocus");
    for (const a of doc.documentElement.attributes) if (a.name !== "style") root.setAttribute(a.name, a.value);
    for (const a of doc.body.attributes) document.body.setAttribute(a.name, a.value);
    document.head.append(...doc.head.childNodes);
    document.body.replaceChildren(...doc.body.childNodes);
    new ResizeObserver(size).observe(document.body);
    new MutationObserver(size).observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true });
    const scripts = [...document.querySelectorAll("script")].filter((s) => !own.has(s) && (!s.type || /javascript|module/.test(s.type)));
    for (const old of scripts) {
      const s = document.createElement("script");
      // "defer"-like code expects the whole document: it's all there already.
      s.textContent = old.textContent;
      if (old.type === "module") s.type = "module";
      old.replaceWith(s);
    }
    // What usually happens after the scripts of a page have run.
    document.dispatchEvent(new Event("DOMContentLoaded", { bubbles: true }));
    window.dispatchEvent(new Event("load"));
    size();
    // Not on an animation frame: those wait while the frame is out of view.
    setTimeout(() => { size(); send({ w: "loaded" }); }, 30);
  };
  const own = new Set(document.scripts);
  let started = false;
  add.call(window, "message", (e) => {
    if (e.source !== up || !e.data) return;
    e.stopImmediatePropagation();
    const m = e.data;
    if (m.w === "init" && !started) { started = true; start(m); }
    else if (m.w === "theme") theme(m.theme);
    else if (m.w === "ping") send({ w: "pong", n: m.n });
  });
  send({ w: "ready" });
})();
`;

export const FRAME_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Widget</title><style>${STYLE}</style></head>
<body><script>${SCRIPT}</script></body></html>
`;

export function frameResponse(): Response {
  return new Response(FRAME_HTML, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": FRAME_CSP,
      "Cache-Control": "no-cache",
      "X-DNS-Prefetch-Control": "off",
      "Permissions-Policy": "camera=(), microphone=(), geolocation=(), display-capture=(), usb=(), serial=(), hid=(), payment=(), clipboard-read=(), clipboard-write=()",
    },
  });
}
