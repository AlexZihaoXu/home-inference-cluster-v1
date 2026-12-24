// Images are sent to the node as PNG or JPEG only (it refuses WebP and others). Anything else the browser
// can decode (WebP, AVIF, GIF → first frame, HEIC where supported, BMP, …) is re-encoded here via a canvas.
// JPEGs pass through untouched unless their EXIF orientation says they're rotated: then the pixels are
// rotated for real, since the model sees raw pixels and ignores EXIF.

export class ImageError extends Error {}

/** Images that browsers show. A drawing (svg) is a text, for the model too; other formats are tried, HEIC can come without a type. */
export const maybeImage = (f: File) => (f.type.startsWith("image/") && f.type !== "image/svg+xml") || (f.type === "" && /\.(heic|heif|avif|jxl)$/i.test(f.name));

const MAX_PNG_BYTES = 8 * 1024 * 1024; // above this, a converted image goes out as JPEG instead

/** "image/png", "image/jpeg" or the browser's claim, from the first bytes when the claim is missing. */
async function typeOf(file: File): Promise<string> {
  const b = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  return file.type || "application/octet-stream";
}

/** EXIF orientation (1–8) of a JPEG, or 1 when there is none. Reads only the first 128 KiB. */
export async function jpegOrientation(file: Blob): Promise<number> {
  const v = new DataView(await file.slice(0, 128 * 1024).arrayBuffer());
  if (v.byteLength < 4 || v.getUint16(0) !== 0xffd8) return 1;
  let off = 2;
  while (off + 4 <= v.byteLength) {
    const marker = v.getUint16(off);
    if ((marker & 0xff00) !== 0xff00 || marker === 0xffda) break; // start of scan: no more metadata
    const len = v.getUint16(off + 2);
    if (marker === 0xffe1 && off + 10 <= v.byteLength && v.getUint32(off + 4) === 0x45786966 /* "Exif" */) {
      const tiff = off + 10;
      if (tiff + 8 > v.byteLength) return 1;
      const little = v.getUint16(tiff) === 0x4949;
      const u16 = (o: number) => v.getUint16(o, little);
      const u32 = (o: number) => v.getUint32(o, little);
      const ifd = tiff + u32(tiff + 4);
      if (ifd + 2 > v.byteLength) return 1;
      const n = u16(ifd);
      for (let i = 0; i < n; i++) {
        const e = ifd + 2 + i * 12;
        if (e + 12 > v.byteLength) return 1;
        if (u16(e) === 0x0112) {
          const o = u16(e + 8);
          return o >= 1 && o <= 8 ? o : 1;
        }
      }
      return 1;
    }
    off += 2 + len;
  }
  return 1;
}

async function decode(file: Blob, name: string): Promise<ImageBitmap> {
  try {
    // "from-image" applies EXIF orientation, so the bitmap is upright.
    return await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new ImageError(`Couldn't read ${name || "this image"}: this browser can't decode its format. Save it as PNG or JPEG and try again.`);
  }
}

function encode(bmp: ImageBitmap, type: "image/png" | "image/jpeg"): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = bmp.width;
  canvas.height = bmp.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new ImageError("Couldn't convert the image (no canvas).");
  if (type === "image/jpeg") {
    ctx.fillStyle = "#ffffff"; // JPEG has no transparency: flatten onto white, not black
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  ctx.drawImage(bmp, 0, 0);
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new ImageError("Couldn't convert the image."))), type, 0.92),
  );
}

const rename = (name: string, ext: string) => `${(name || "image").replace(/\.[^.]*$/, "")}.${ext}`;

/** The file to upload: PNG or JPEG, upright. Throws ImageError with a message for the person. */
export async function prepareImage(file: File): Promise<File> {
  const type = await typeOf(file);
  if (type === "image/png") return file;
  if (type === "image/jpeg") {
    if ((await jpegOrientation(file)) <= 1) return file;
    const bmp = await decode(file, file.name);
    try {
      return new File([await encode(bmp, "image/jpeg")], rename(file.name, "jpg"), { type: "image/jpeg" });
    } finally {
      bmp.close();
    }
  }
  if (type && !type.startsWith("image/") && type !== "application/octet-stream") {
    throw new ImageError(`${file.name || "That file"} isn't an image.`);
  }
  const bmp = await decode(file, file.name);
  try {
    // Photos (HEIC/HEIF) become JPEG; everything else PNG, which keeps transparency, unless it gets too big.
    if (/hei[cf]/i.test(type) || /\.hei[cf]$/i.test(file.name)) {
      return new File([await encode(bmp, "image/jpeg")], rename(file.name, "jpg"), { type: "image/jpeg" });
    }
    const png = await encode(bmp, "image/png");
    if (png.size <= MAX_PNG_BYTES) return new File([png], rename(file.name, "png"), { type: "image/png" });
    return new File([await encode(bmp, "image/jpeg")], rename(file.name, "jpg"), { type: "image/jpeg" });
  } finally {
    bmp.close();
  }
}
