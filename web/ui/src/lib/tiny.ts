// Very small pictures, such as pixel art and icons: shown enlarged by a whole number, with their pixels sharp. At their own size
// they'd be a dot, and rounded corners would cut most of them away.

const TINY = 64;
/** On a page of their own also those that are a bit larger. */
const SMALL = 128;
export const isTiny = (w: number, h: number, limit = TINY) => w > 0 && h > 0 && Math.max(w, h) <= limit;
/** How many times as large it's shown to stay within `most`, and at least once. */
export const times = (w: number, h: number, mostW: number, mostH = mostW) => Math.max(1, Math.floor(Math.min(mostW / w, mostH / h)));
/** In a conversation, in pixels. */
export const IN_CHAT = 128;

/** For an image that has loaded. `most`: null keeps the size it has on the page. */
export function sharpen(img: HTMLImageElement, most: number | readonly [w: number, h: number] | null, limit = TINY) {
  const { naturalWidth: w, naturalHeight: h, style } = img;
  const tiny = isTiny(w, h, limit);
  style.imageRendering = tiny ? "pixelated" : "";
  if (most === null) return;
  const [mostW, mostH] = typeof most === "number" ? [most, most] : most;
  const k = tiny ? times(w, h, mostW, mostH) : 0;
  style.width = k ? `${w * k}px` : "";
  style.height = k ? `${h * k}px` : "";
  // A border comes on top, so that every pixel is equally large.
  style.boxSizing = k ? "content-box" : "";
  style.borderRadius = k ? "6px" : "";
  style.objectFit = k ? "fill" : "";
  img.toggleAttribute("data-tiny", k > 0);
}
/** Alone over the page: as large as there is room, up to 512 pixels. */
export const sharpenLarge = (img: HTMLImageElement, roomW: number, roomH: number) => sharpen(img, [Math.min(512, roomW), Math.min(512, roomH)], SMALL);
