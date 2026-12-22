import type { ReactNode } from "react";
import { HourglassIcon } from "./icons/HourglassIcon";
import { ScanTextIcon } from "./icons/ScanTextIcon";

/**
 * What goes on before anything is written, in place of the dot: it waits for its turn while others are being answered, or
 * the model reads. It takes no room, so nothing moves when it comes and goes (index.css). A short while doesn't show it at
 * all. Later in a reply the line under it says that it waits (LiveStats).
 */
export function BeforeWriting({ state }: { state: "waits" | "reads" | null }) {
  const line = (on: boolean, icon: ReactNode, text: string) => (
    <span role="status" data-on={on || undefined} className="turn-wait">
      {icon}
      {text}
    </span>
  );
  return (
    <>
      {line(state === "waits", <HourglassIcon className="size-3.5" />, "Waiting for its turn…")}
      {line(state === "reads", <ScanTextIcon on className="size-3.5" />, "Reading…")}
    </>
  );
}
