// Parts of a file, as browsers ask for them to play a video or to go on with a download (RFC 9110, 14).

/** The bytes that are asked for, both ends included. "all": none, or in a way that isn't done here, so the whole file goes.
 * "none": there's nothing at that place. */
export function rangeOf(header: string | null, size: number): { from: number; to: number } | "all" | "none" {
  const m = /^bytes=(\d{0,15})-(\d{0,15})$/.exec(header?.trim() ?? "");
  if (!m || (!m[1] && !m[2])) return "all";
  if (!m[1]) {
    const last = Math.min(size, Number(m[2]));
    return last ? { from: size - last, to: size - 1 } : "none";
  }
  const from = Number(m[1]), to = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (m[2] && Number(m[2]) < from) return "all";
  return from < size ? { from, to } : "none";
}

/** For `Content-Disposition`: saved under this name. */
export const saveAs = (name: string) => `attachment; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;
