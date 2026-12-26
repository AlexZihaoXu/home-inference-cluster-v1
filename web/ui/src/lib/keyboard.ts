// The keyboard of a phone. An iPhone lays it over the page and doesn't say so to the layout: a window in the middle ends up half behind it, and to show the field
// it pushes the whole page up, with its header. This says how much can't be seen: --above and --below on the page's root, with data-keyboard while there is one, and
// the page and its windows are only as high as what is left (index.css). Android makes the page itself smaller, and all of this stays away.
//
// iOS moves the page for every field that gets the focus from a finger, also one that can be seen well. It doesn't for focus({ preventScroll: true }), so a tap on a field
// of the page becomes that. And it says that the keyboard is there only once it is, so the page makes room at the tap already, as much as the keyboard took last time.

/** Less than this is no keyboard. */
const LEAST = 80;
/** ms until the keyboard must have come or gone. After that only what is measured counts: with a real keyboard none comes. */
const WAIT_MS = 900;
/** ms until the page has its new height (index.css). */
const ROOM_MS = 300;
const KEPT = "keyboard-height";

/** What is out of sight above and below, in px; null without a keyboard. `scale`: somebody zoomed in, and it's that. */
export function covered(page: number, v: { height: number; offsetTop: number; scale: number }): { above: number; below: number } | null {
  if (v.scale > 1.01 || page - v.height < LEAST) return null;
  const above = Math.max(0, Math.round(v.offsetTop));
  return { above, below: Math.max(0, Math.round(page - v.height - above)) };
}

/** Whether what is measured can be believed already, `px` being expected: 0 for a keyboard that goes. On its way it is seen at any height. */
export const arrived = (px: number, now: { above: number; below: number } | null): boolean => (px === 0 ? now === null : now !== null && now.above + now.below >= px * 0.9);

const WRITES = 'textarea, input:not([type]), input:is([type="text"], [type="search"], [type="email"], [type="password"], [type="url"], [type="tel"], [type="number"])';
/** What is as high as the space above the keyboard. */
const PAGE = "[data-app], .file-cover";
/** The field of the page itself, not of a window over it: those have their own place beside the keyboard. */
const fieldOf = (e: EventTarget | null) => (e instanceof Element ? e.closest<HTMLTextAreaElement | HTMLInputElement>(WRITES) : null);
const onPage = (e: Element | null) => !!e?.closest(PAGE);

export function followKeyboard(): void {
  const v = window.visualViewport, root = document.documentElement;
  if (!v) return;
  /** What the keyboard should take soon, px. */
  let ahead: number | null = null, timer: ReturnType<typeof setTimeout> | undefined;

  const show = (c: { above: number; below: number } | null) => {
    if (c && !root.hasAttribute("data-keyboard")) {
      // The field may be further down in what scrolls: an edited message.
      setTimeout(() => { const e = fieldOf(document.activeElement); if (e && onPage(e) && root.hasAttribute("data-keyboard")) e.scrollIntoView({ block: "nearest" }); }, ROOM_MS);
    }
    root.toggleAttribute("data-keyboard", c !== null);
    for (const [name, px] of [["--above", c?.above], ["--below", c?.below]] as const) if (px === undefined) root.style.removeProperty(name); else root.style.setProperty(name, `${px}px`);
  };
  const look = () => {
    const c = covered(window.innerHeight, v);
    if (ahead !== null) {
      if (!arrived(ahead, c)) return;
      ahead = null;
      clearTimeout(timer);
    }
    show(c);
    if (!c || !onPage(document.activeElement)) return;
    // Pushed up all the same: back, there is room for the field.
    if (c.above > 0) window.scrollTo(0, 0);
    try { localStorage.setItem(KEPT, `${window.innerWidth} ${c.above + c.below}`); } catch { /* No storage: measured each time. */ }
  };
  v.addEventListener("resize", look);
  v.addEventListener("scroll", look);

  if (!CSS.supports("-webkit-touch-callout", "none")) return; // Only iOS.
  const expect = (px: number) => {
    ahead = px;
    clearTimeout(timer);
    timer = setTimeout(() => { ahead = null; look(); }, WAIT_MS);
    show(px ? { above: 0, below: px } : null);
  };
  document.addEventListener("focusin", (e) => {
    if (!fieldOf(e.target) || !onPage(e.target as Element) || root.hasAttribute("data-keyboard")) return;
    let kept: string[] = [];
    try { kept = localStorage.getItem(KEPT)?.split(" ") ?? []; } catch { /* As above. */ }
    const px = Number(kept[1]);
    if (Number(kept[0]) === window.innerWidth && px >= LEAST && px < window.innerHeight * 0.7) expect(px);
  });
  document.addEventListener("focusout", () => setTimeout(() => {
    if (root.hasAttribute("data-keyboard") && !fieldOf(document.activeElement)) expect(0);
  }));

  let tap: { x: number; y: number; at: number } | null = null;
  document.addEventListener("touchstart", (e) => {
    const t = e.touches[0]!;
    tap = e.touches.length === 1 ? { x: t.clientX, y: t.clientY, at: e.timeStamp } : null;
  }, { passive: true });
  document.addEventListener("touchend", (e) => {
    const t = e.changedTouches[0], from = tap, field = fieldOf(e.target);
    tap = null;
    if (!t || !from || !field || field.disabled || field === document.activeElement || !onPage(field) || !e.cancelable || e.defaultPrevented) return;
    if (e.timeStamp - from.at > 400 || Math.hypot(t.clientX - from.x, t.clientY - from.y) > 10) return;
    e.preventDefault();
    field.focus({ preventScroll: true });
  }, { passive: false });
  // With the keyboard there iOS lets a finger push the page about, wherever nothing under it scrolls.
  document.addEventListener("touchmove", (e) => {
    if (!e.cancelable || e.touches.length !== 1 || !root.hasAttribute("data-keyboard") || !(e.target instanceof Element) || !onPage(e.target)) return;
    for (let el: Element | null = e.target; el && !el.matches(PAGE); el = el.parentElement) {
      const s = getComputedStyle(el);
      if ((el.scrollHeight > el.clientHeight && /auto|scroll/.test(s.overflowY)) || (el.scrollWidth > el.clientWidth && /auto|scroll/.test(s.overflowX)) || el.matches('input[type="range"], [role="slider"]')) return;
    }
    e.preventDefault();
  }, { passive: false });
}
