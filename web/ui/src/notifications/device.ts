// This browser as a device that gets notifications: whether it can, the permission, and its subscription, which the server sends to.
// What shows them is public/sw.js.

export const WORKER = "/sw.js";
/** The browser has to have it running by then. */
const READY_MS = 15_000;

/** What is asked of the browser, so that it can be tested. */
export interface Facts {
  ua: string;
  /** An iPad says it's a Mac, but no Mac has a touch screen. */
  touch: number;
  /** Opened from the Home Screen, as an app. */
  app: boolean;
  /** The browser has what it takes. */
  can: boolean;
  permission: NotificationPermission;
  /** Brave and others that say in their own way who they are. */
  brand?: string;
}

export type System = "iPhone" | "iPad" | "Android" | "Windows" | "ChromeOS" | "Mac" | "Linux";
export function systemOf({ ua, touch }: Pick<Facts, "ua" | "touch">): System | null {
  if (/iPhone|iPod/.test(ua)) return "iPhone";
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && touch > 1)) return "iPad";
  if (/Android/.test(ua)) return "Android";
  if (/Windows/.test(ua)) return "Windows";
  if (/CrOS/.test(ua)) return "ChromeOS";
  if (/Macintosh/.test(ua)) return "Mac";
  return /Linux|X11/.test(ua) ? "Linux" : null;
}
const BROWSERS: ReadonlyArray<[RegExp, string]> = [
  [/Edg(e|A|iOS)?\//, "Edge"], [/OPR\/|OPT\//, "Opera"], [/SamsungBrowser\//, "Samsung Internet"], [/Vivaldi\//, "Vivaldi"],
  [/Firefox\/|FxiOS\//, "Firefox"], [/Chrome\/|CriOS\//, "Chrome"], [/Version\/.*Safari\//, "Safari"],
];
export const browserOf = ({ ua, brand }: Pick<Facts, "ua" | "brand">): string | null => brand ?? BROWSERS.find(([is]) => is.test(ua))?.[1] ?? null;

/** What the device is called in the list: "Chrome on Android". */
export function nameOf(f: Pick<Facts, "ua" | "touch" | "brand">): string {
  const [browser, system] = [browserOf(f), systemOf(f)];
  return browser && system ? `${browser} on ${system}` : (system ?? browser ?? "A browser");
}

/** `home`: an iPhone or iPad only has them for apps on its Home Screen. `old`: it has them since iOS 16.4. */
export type Ability = "yes" | "blocked" | "no" | "home" | "old";
export function abilityOf(f: Facts): Ability {
  const system = systemOf(f);
  if (!f.can) return system !== "iPhone" && system !== "iPad" ? "no" : f.app ? "old" : "home";
  return f.permission === "denied" ? "blocked" : "yes";
}

/** Where blocked notifications are allowed again. */
export function whereToAllow(f: Facts, product: string): string {
  const [browser, system] = [browserOf(f), systemOf(f)];
  if (system === "iPhone" || system === "iPad") return `Allow them in the ${system}'s Settings, under Notifications, ${product}.`;
  if (f.app) return system === "Android" ? `Allow them in Android's settings, under Notifications, ${product}.` : `Allow them for this site in ${browser ?? "the browser"}'s settings.`;
  if (browser === "Safari") return "Allow them in Safari's settings, under Websites, Notifications.";
  return `Allow them with the icon beside the address, at the top${system === "Android" ? " or bottom" : ""} of ${browser ?? "the browser"}.`;
}

export function facts(): Facts {
  const n = navigator as Navigator & { standalone?: boolean; brave?: unknown };
  return {
    ua: n.userAgent, touch: n.maxTouchPoints ?? 0, brand: n.brave ? "Brave" : undefined,
    app: n.standalone === true || matchMedia("(display-mode: standalone)").matches,
    can: "serviceWorker" in n && "PushManager" in window && "Notification" in window,
    permission: "Notification" in window ? Notification.permission : "default",
  };
}

const bytes = (key: string) => Uint8Array.from(atob(key.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
/** Whether a subscription is for the server with this key. A browser that doesn't say counts as yes. */
export function isFor(s: Pick<PushSubscription, "options">, key: string): boolean {
  const own = s.options?.applicationServerKey;
  if (!own) return true;
  const [a, b] = [new Uint8Array(own), bytes(key)];
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

/** The browser's subscription, if it has one. */
export async function subscription(): Promise<PushSubscription | null> {
  if (!("serviceWorker" in navigator)) return null;
  const w = await navigator.serviceWorker.getRegistration("/");
  return (await w?.pushManager?.getSubscription()) ?? null;
}

/** Subscribes for the server with this key; one that was for another server ends. The permission has to be there. */
export async function subscribe(key: string): Promise<PushSubscription> {
  await navigator.serviceWorker.register(WORKER, { scope: "/" });
  let late: ReturnType<typeof setTimeout> | undefined;
  const w = await Promise.race([
    navigator.serviceWorker.ready,
    new Promise<never>((_, no) => (late = setTimeout(() => no(new Error("This browser didn't get ready for notifications. Load the page again and try once more.")), READY_MS))),
  ]).finally(() => clearTimeout(late));
  const old = await w.pushManager.getSubscription();
  if (old && isFor(old, key)) return old;
  await old?.unsubscribe();
  try {
    return await w.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(key) });
  } catch (err) {
    if ((err as Error).name === "NotAllowedError") throw err;
    throw new Error("This browser can't reach its notification service right now. Try again in a moment.");
  }
}

/** Ends the browser's own subscription: nothing can be sent here any more. */
export async function unsubscribe(): Promise<void> {
  await (await subscription())?.unsubscribe();
}
