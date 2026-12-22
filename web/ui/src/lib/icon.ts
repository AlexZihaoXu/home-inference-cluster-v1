// The app's face in the browser's tab: a soft blob with two eyes, in the accent color. public/favicon.svg is the same in the
// default one, for before the app has started.

import { contrast, parseHex } from "./color";

export const BODY = "M30.37 14.84C31.53 24.35 27.14 28.64 17.30 29.85C8.46 30.93 3.21 27.51 1.94 17.22C0.80 7.93 5.58 3.68 14.85 2.54C24.51 1.35 29.13 4.76 30.37 14.84Z";
export const EYES = [[12.1, 14.7], [19.8, 13.8]] as const;
const INK = "#2a1812";
const LIGHT = "#fff8f2";

/** Eyes that can be seen on this color. */
export function inkOn(color: string): string {
  const [c, ink] = [parseHex(color), parseHex(INK)];
  return c && ink && contrast(c, ink) < 2.5 ? LIGHT : INK;
}

export function iconSvg(color: string): string {
  const eyes = inkOn(color);
  const eye = ([x, y]: readonly [number, number]) => `<rect x="${(x - 1.8).toFixed(1)}" y="${(y - 4).toFixed(1)}" width="3.6" height="8" rx="1.8" transform="rotate(-7 ${x} ${y})"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><path fill="${color}" d="${BODY}"/><g fill="${eyes}">${EYES.map(eye).join("")}</g></svg>`;
}

/** Puts it in the tab. */
export function showIcon(doc: Document, color: string) {
  const link = doc.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (link && parseHex(color)) link.href = `data:image/svg+xml,${encodeURIComponent(iconSvg(color))}`;
}
