import { cn } from "@/lib/utils";
import { ArrowDownIcon, ArrowUpIcon, TextIcon } from "lucide-react";
import type { ReactNode, Ref } from "react";

/** Tokens with their direction: up to the model (read), down from it (written), or all that it has before it (context).
 * With data-on its arrow breathes (index.css). */
export function Flow({ way, className, children, ref }: { way: "in" | "out" | "context"; className?: string; children?: ReactNode; ref?: Ref<HTMLSpanElement> }) {
  const Icon = { in: ArrowUpIcon, out: ArrowDownIcon, context: TextIcon }[way];
  return (
    <span ref={ref} className={cn("flow", `flow-${way}`, className)}>
      <Icon aria-hidden />
      <span>{children}</span>
    </span>
  );
}
