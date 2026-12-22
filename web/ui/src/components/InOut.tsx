import { cn } from "@/lib/utils";
import { ArrowDownIcon, ArrowUpIcon } from "lucide-react";
import type { ReactNode, Ref } from "react";

/** Tokens with their direction: up to the model (read), down from it (written). With data-on its arrow breathes (index.css). */
export function Flow({ way, children, ref }: { way: "in" | "out"; children?: ReactNode; ref?: Ref<HTMLSpanElement> }) {
  const Icon = way === "in" ? ArrowUpIcon : ArrowDownIcon;
  return (
    <span ref={ref} className={cn("flow", `flow-${way}`)}>
      <Icon aria-hidden />
      <span>{children}</span>
    </span>
  );
}
