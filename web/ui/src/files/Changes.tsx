import { cn } from "@/lib/utils";

/** Lines a change added and removed. */
export interface Counts { added?: number; removed?: number }

const int = (n: number) => n.toLocaleString("en-US");
const lines = (n: number) => `${int(n)} ${n === 1 ? "line" : "lines"}`;
const inWords = (a: number, r: number) => [a && `${lines(a)} added`, r && `${lines(r)} removed`].filter(Boolean).join(", ");

/** "+11 −2", in green and red; nothing when nothing is known or changed. `bars`: as two small bars, where there's little room. */
export function Changes({ added = 0, removed = 0, bars = false, className }: Counts & { bars?: boolean; className?: string }) {
  if (!added && !removed) return null;
  const words = inWords(added, removed);
  if (bars) {
    // The length grows with the root, so that a small change is seen beside a large one.
    const width = (n: number) => `${Math.min(24, Math.max(4, Math.round(Math.sqrt(n) * 4)))}px`;
    return (
      <span className={cn("changes changes-bars", className)} role="img" aria-label={words} title={words}>
        {added > 0 && <i className="changes-added" style={{ width: width(added) }} />}
        {removed > 0 && <i className="changes-removed" style={{ width: width(removed) }} />}
      </span>
    );
  }
  return (
    <span className={cn("changes", className)} title={words}>
      <span className="sr-only">{words}</span>
      {added > 0 && <span className="changes-added" aria-hidden>+{int(added)}</span>}
      {removed > 0 && <span className="changes-removed" aria-hidden>−{int(removed)}</span>}
    </span>
  );
}
