import type { ReactNode } from "react";
import { HourglassIcon } from "./icons/HourglassIcon";
import { ScanTextIcon } from "./icons/ScanTextIcon";

/**
 * What goes on before anything is written, in place of the dot: it waits for its turn while others are being answered, or
 * the model reads. It takes no room, so nothing moves when it comes and goes (index.css). A short while doesn't show it at
 * all. Later in a reply the line under it says that it waits (LiveStats).
 */
/** In line to be let in: how many people are before one. Else only the next turn is awaited. */
export const inLine = (ahead: number | null) => (ahead === null ? "Waiting for its turn…" : ahead === 0 ? "Next in line…" : `In line, ${ahead === 1 ? "1 person" : `${ahead} people`} ahead…`);

export function BeforeWriting({ state, ahead = null }: { state: "waits" | "reads" | null; ahead?: number | null }) {
  const line = (on: boolean, icon: ReactNode, text: string) => (
    <span role="status" data-on={on || undefined} className="turn-wait">
      {icon}
      {text}
    </span>
  );
  return (
    <>
      {line(state === "waits", <HourglassIcon className="size-3.5" />, inLine(ahead))}
      {line(state === "reads", <ScanTextIcon on className="size-3.5" />, "Reading…")}
    </>
  );
}
