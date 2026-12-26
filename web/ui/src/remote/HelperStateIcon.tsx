// How a helper is, as an icon: what it does right now while it works, the same one that such a step has in the conversation.

import { HelperIcon } from "@/components/icons/HelperIcon";
import { HourglassIcon } from "@/components/icons/HourglassIcon";
import { cn } from "@/lib/utils";
import { CheckIcon, CircleStopIcon, MessageCircleIcon, TriangleAlertIcon } from "lucide-react";
import { ToolIcon } from "./Steps";
import { isReady } from "./running";
import type { Helper } from "./types";

/** `plain`: in the conversation one that is done looks like any step, without a mark. */
export function HelperStateIcon({ h, still, plain, className }: { h: Pick<Helper, "state" | "now" | "ready">; still?: boolean; plain?: boolean; className?: string }) {
  const key = h.state === "running" ? (h.now?.tool ?? "thinks") : isReady(h) ? "ready" : h.state;
  const icon = () => {
    if (isReady(h)) return <MessageCircleIcon className={className} aria-hidden />;
    switch (h.state) {
      case "waiting": return <HourglassIcon className={cn(className, still && "remote-still")} />;
      case "running": return h.now ? <ToolIcon tool={h.now.tool} on={!still} fresh={!still} className={className} /> : <HelperIcon on={!still} className={className} />;
      case "stopping": return <HelperIcon className={className} />;
      case "done": return plain ? <HelperIcon className={className} /> : <CheckIcon className={className} aria-hidden />;
      case "stopped": return <CircleStopIcon className={className} aria-hidden />;
      default: return <TriangleAlertIcon className={cn(className, !plain && "text-destructive")} aria-hidden />;
    }
  };
  return <span key={key} className="remote-turns shrink-0">{icon()}</span>;
}
