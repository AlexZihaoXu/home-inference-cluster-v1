// The words about this browser and the devices in Settings, "Notifications".

import { type Ability, browserOf, type Facts, nameOf, systemOf, whereToAllow } from "@/notifications/device";
import type { Device } from "@/notifications/calls";
import { dayInText, timeLabel } from "@/lib/time";

/** What stands under "This device". */
export function aboutHere(can: Ability, f: Facts, product: string): string {
  switch (can) {
    case "home": return `Add ${product} to your Home Screen first: Share, then Add to Home Screen. Open it from there and turn this on. It needs iOS 16.4 or newer.`;
    case "old": return "It needs iOS 16.4 or newer.";
    case "no": return "This browser can't show notifications from this site.";
    case "blocked": return `They're blocked here. ${whereToAllow(f, product)}`;
    default: return browserOf(f) && systemOf(f) ? `Get them here, in ${nameOf(f)}` : "Get them here";
  }
}

/** After a test: whether it shows up is up to the device. */
export const testSent = (f: Facts, product: string): string =>
  `Sent. If nothing shows up, check in this device's own settings that ${f.app ? product : (browserOf(f) ?? "the browser")} may notify you.`;

const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString();
/** The line under a device's name. */
export function aboutDevice(d: Pick<Device, "added" | "last_ok">, now = Date.now()): string {
  const added = `Added ${dayInText(d.added, new Date(now))}`;
  if (d.last_ok === null) return `${added}, not reached yet`;
  return `${added}, last reached ${sameDay(d.last_ok, now) ? `at ${timeLabel(d.last_ok).replace(/\s/g, "\u00a0")}` : dayInText(d.last_ok, new Date(now))}`;
}
