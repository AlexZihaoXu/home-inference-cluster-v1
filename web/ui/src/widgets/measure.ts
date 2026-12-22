// How wide a text is drawn, for laying out drawings (INF-5).

let pen: CanvasRenderingContext2D | null | undefined;
const known = new Map<string, number>();

export function textWidth(s: string, size: number, mono = false): number {
  pen ??= typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
  if (!pen) return s.length * size * 0.56;
  const key = `${size}${mono ? "m" : "s"}${s}`;
  let w = known.get(key);
  if (w === undefined) {
    const css = getComputedStyle(document.documentElement);
    pen.font = `${size}px ${mono ? css.getPropertyValue("--font-mono") || "monospace" : getComputedStyle(document.body).fontFamily}`;
    w = pen.measureText(s).width;
    if (known.size > 3000) known.clear();
    known.set(key, w);
  }
  return w;
}
