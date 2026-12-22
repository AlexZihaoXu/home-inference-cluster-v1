// Tells an open tab that the server has a newer build. The built index.html names its scripts and styles by
// content hash, so a different set of names means a different build; no version number is needed.

import { useEffect, useState } from "react";

const CHECK_EVERY_MS = 2 * 60_000;

/** The hashed files an index.html loads, sorted. Empty for a page without any (the dev server, an error page). */
export function assetsIn(html: string): string[] {
  return [...new Set([...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]!))].sort();
}

/** Different builds? Unknown (an empty list) never counts as different. */
export function isNewer(current: string[], served: string[]): boolean {
  return current.length > 0 && served.length > 0 && current.join() !== served.join();
}

/** The files this page was loaded with; later chunks (math) are added to the head as it runs, so read it at once. */
const loadedWith = typeof document === "undefined" ? [] : assetsIn(document.documentElement.outerHTML);

/** True once the server has a newer build. Asks every two minutes while the tab is visible, and when it's shown again. */
export function useNewVersion(): boolean {
  const [newer, setNewer] = useState(false);
  useEffect(() => {
    if (newer || loadedWith.length === 0) return;
    let last = 0;
    const check = async () => {
      if (document.hidden || Date.now() - last < 5000) return;
      last = Date.now();
      try {
        const res = await fetch("/", { cache: "no-store" });
        if (res.ok && isNewer(loadedWith, assetsIn(await res.text()))) setNewer(true);
      } catch {
        // offline or restarting: ask again later
      }
    };
    const timer = window.setInterval(check, CHECK_EVERY_MS);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
    };
  }, [newer]);
  return newer;
}
