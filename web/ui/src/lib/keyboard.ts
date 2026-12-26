// The keyboard of a phone. An iPhone lays it over the page and doesn't say so to the layout, so a window in the middle ends up half behind it. This says how much
// can't be seen: --above and --below on the page's root, with data-keyboard while there is one (index.css). Android makes the page itself smaller, and both stay away.

/** Less than this is no keyboard. */
const LEAST = 80;

/** What is out of sight above and below, in px; null without a keyboard. `scale`: somebody zoomed in, and it's that. */
export function covered(page: number, v: { height: number; offsetTop: number; scale: number }): { above: number; below: number } | null {
  if (v.scale > 1.01 || page - v.height < LEAST) return null;
  const above = Math.max(0, Math.round(v.offsetTop));
  return { above, below: Math.max(0, Math.round(page - v.height - above)) };
}

export function followKeyboard(): void {
  const v = window.visualViewport, root = document.documentElement;
  if (!v) return;
  const look = () => {
    const c = covered(window.innerHeight, v);
    root.toggleAttribute("data-keyboard", c !== null);
    for (const [name, px] of [["--above", c?.above], ["--below", c?.below]] as const) if (px === undefined) root.style.removeProperty(name); else root.style.setProperty(name, `${px}px`);
  };
  v.addEventListener("resize", look);
  v.addEventListener("scroll", look);
}
