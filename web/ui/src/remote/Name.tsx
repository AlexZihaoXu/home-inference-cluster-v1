// The name of a file or folder in a row: whole, or without its middle where there isn't room for all of it.

import { useLayoutEffect, useRef, useState } from "react";
import { shorten } from "./finder";

const read = new WeakMap<Element, () => void>();
const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver((all) => all.forEach((e) => read.get(e.target)?.()));
let pen: CanvasRenderingContext2D | null = null;

export function Name({ name }: { name: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [short, setShort] = useState<string | null>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    let was = 0;
    const look = () => {
      const room = el.clientWidth;
      if (room === was) return;
      was = room;
      if (!room || el.scrollWidth <= room) return setShort(null);
      pen ??= document.createElement("canvas").getContext("2d");
      if (!pen) return;
      pen.font = getComputedStyle(el).font;
      setShort(shorten(name, (text) => pen!.measureText(text).width <= room));
    };
    look();
    read.set(el, look);
    sizes?.observe(el);
    return () => sizes?.unobserve(el);
  }, [name]);
  return (
    <span ref={ref} className="finder-name" data-short={short === null ? undefined : short}><span>{name}</span></span>
  );
}
