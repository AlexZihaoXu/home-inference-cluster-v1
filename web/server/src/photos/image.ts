// What a picture's bytes are: its type and size, read from the header without decoding anything. Only these types are
// ever served (never SVG or HTML, whatever the site calls them), and a picture that would take a lot of memory to show
// (a small file can hold a huge one) is refused by the size in its header.

export interface ImageInfo {
  mime: "image/jpeg" | "image/png" | "image/webp" | "image/gif" | "image/avif";
  width: number;
  height: number;
}

const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.subarray(from, to));

export function readImage(b: Uint8Array): ImageInfo | null {
  if (b.length < 32) return null;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const info = (mime: ImageInfo["mime"], size: [number, number] | null) => (size && size[0] > 0 && size[1] > 0 ? { mime, width: size[0], height: size[1] } : null);
  if (v.getUint32(0) === 0x89504e47 && v.getUint32(4) === 0x0d0a1a0a) return info("image/png", ascii(b, 12, 16) === "IHDR" ? [v.getUint32(16), v.getUint32(20)] : null);
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return info("image/jpeg", jpegSize(b, v));
  if (/^GIF8[79]a$/.test(ascii(b, 0, 6))) return info("image/gif", [v.getUint16(6, true), v.getUint16(8, true)]);
  if (ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 12) === "WEBP") return info("image/webp", webpSize(b, v));
  if (ascii(b, 4, 8) === "ftyp" && /avi[fs]/.test(ascii(b, 8, Math.min(b.length, v.getUint32(0), 64)))) return info("image/avif", avifSize(b, v));
  return null;
}

function jpegSize(b: Uint8Array, v: DataView): [number, number] | null {
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return null;
    const kind = b[i + 1]!;
    if (kind === 0xff) {
      i++;
      continue;
    }
    // The frame header: SOF0 to SOF15, without the three codes in between that are something else.
    if (kind >= 0xc0 && kind <= 0xcf && kind !== 0xc4 && kind !== 0xc8 && kind !== 0xcc) return [v.getUint16(i + 7), v.getUint16(i + 5)];
    if (kind === 0xda || kind === 0xd9) return null;
    i += 2 + v.getUint16(i + 2);
  }
  return null;
}

function webpSize(b: Uint8Array, v: DataView): [number, number] | null {
  const u24 = (at: number) => b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16);
  switch (ascii(b, 12, 16)) {
    case "VP8X":
      return [u24(24) + 1, u24(27) + 1];
    case "VP8 ":
      return u24(23) === 0x2a019d ? [v.getUint16(26, true) & 0x3fff, v.getUint16(28, true) & 0x3fff] : null;
    case "VP8L": {
      const bits = v.getUint32(21, true);
      return b[20] === 0x2f ? [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1] : null;
    }
    default:
      return null;
  }
}

/** The largest size in the file's "ispe" boxes: a file can hold a small preview or tiles too. */
function avifSize(b: Uint8Array, v: DataView): [number, number] | null {
  let best: [number, number] | null = null;
  const end = Math.min(b.length - 16, 64 * 1024);
  for (let i = 8; i < end; i++) {
    if (b[i] !== 0x69 || ascii(b, i, i + 4) !== "ispe") continue;
    const size: [number, number] = [v.getUint32(i + 8), v.getUint32(i + 12)];
    if (!best || size[0] * size[1] > best[0] * best[1]) best = size;
  }
  return best;
}

const MIN_SIDE = 160;
const MIN_LONG_SIDE = 300;
/** Showing a picture takes 4 bytes for each pixel: 100 MB here. */
export const MAX_PIXELS = 25_000_000;
/** Banners and strips. */
const MAX_RATIO = 3;

/** Why a picture isn't fit to show, or null. */
export function unfit(i: ImageInfo): string | null {
  const [short, long] = [Math.min(i.width, i.height), Math.max(i.width, i.height)];
  if (short < MIN_SIDE || long < MIN_LONG_SIDE) return "too small";
  if (i.width * i.height > MAX_PIXELS || long > 16_000) return "too many pixels";
  if (long / short > MAX_RATIO) return "too long";
  return null;
}
