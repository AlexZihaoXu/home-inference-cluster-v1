import { HourglassIcon } from "./icons/HourglassIcon";

/**
 * "Waiting for its turn…" with an hourglass in place of the dot, before anything is written, while others are being answered.
 * It takes no room,
 * so nothing moves when it comes and goes (index.css). A short wait doesn't show it at all. Later in a reply the line
 * under it says so (LiveStats).
 */
export function TurnWait({ on }: { on: boolean }) {
  return (
    <span role="status" data-on={on || undefined} className="turn-wait">
      <HourglassIcon className="size-3.5" />
      Waiting for its turn…
    </span>
  );
}
