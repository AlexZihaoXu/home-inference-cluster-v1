import { cn } from "@/lib/utils";

/**
 * "Waiting for its turn…", while others are being answered. It takes no room: it lies beside the dot, or in the empty
 * space under the reply, so nothing moves when it comes and goes (index.css). A short wait doesn't show it at all.
 */
export function TurnWait({ on, beside }: { on: boolean; beside?: boolean }) {
  return (
    <span role="status" data-on={on || undefined} className={cn("turn-wait", beside && "turn-wait-beside")}>
      Waiting for its turn…
    </span>
  );
}
