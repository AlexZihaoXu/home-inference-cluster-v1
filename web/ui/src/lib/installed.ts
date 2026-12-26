// The installed app holds still like any other app: two fingers or a double tap don't zoom the page. In a browser's tab they still do, as people
// may need that to read. What zooms by itself, like a plot, follows the fingers on its own and isn't touched by this.

/** From the Home Screen of an iPhone or iPad. There a swipe from an edge goes back or forward through the page's history, which is no way to move in an app, and
 * can't be turned off. So the installed app makes no history there (state.tsx, files/panel-host.tsx): all that opens has its own way back. */
export const onHomeScreen = (): boolean => typeof navigator !== "undefined" && (navigator as Navigator & { standalone?: boolean }).standalone === true;
export const isInstalled = (): boolean => onHomeScreen() || matchMedia("(display-mode: standalone)").matches;

export function holdStill(): void {
  if (!isInstalled()) return;
  document.documentElement.style.touchAction = "pan-x pan-y";
  // Also for fingers on a frame inside the page, which the line above doesn't reach.
  const view = document.querySelector('meta[name="viewport"]');
  view?.setAttribute("content", `${view.getAttribute("content")}, maximum-scale=1, user-scalable=no`);
  // Safari's own event of a pinch. Older ones don't go by the two above in every place.
  document.addEventListener("gesturestart", (e) => e.preventDefault(), { passive: false });
}
