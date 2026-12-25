// The service worker: it shows notifications, also while no page is open, and nothing else. It answers no requests, keeps nothing
// and logs nothing. It's there once somebody turns on notifications (src/notifications/device.ts).

const HOME = "/";
const ANSWER_MS = 800;

/** An address on this site, else the home page. */
function ownPath(path) {
  try {
    const u = new URL(typeof path === "string" ? path : HOME, self.location.origin);
    const own = u.pathname + u.search + u.hash;
    return u.origin === self.location.origin && /^\/(?![/\\])/.test(own) ? own : HOME;
  } catch {
    return HOME;
  }
}
const words = (x) => (typeof x === "string" ? x : "");

// A new version takes over at once: no page depends on the old one.
self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("push", (e) => {
  let m = null;
  try {
    m = e.data && e.data.json();
  } catch {
    // Not ours. Something has to be shown all the same: browsers take the permission away otherwise.
  }
  const { title, body, tag, path } = m && typeof m === "object" ? m : {};
  e.waitUntil(
    self.registration.showNotification(words(title) || "HIC", {
      body: words(body),
      icon: "/icons/icon-192.png",
      data: { path: ownPath(path) },
      // One with the same tag takes the old one's place, and is heard again.
      ...(words(tag) && { tag, renotify: true }),
    }),
  );
});

/** Where a page is. None: it isn't one of the app, nobody is signed in there, or the browser has put it to sleep. */
const whereIs = (page) =>
  new Promise((done) => {
    const { port1, port2 } = new MessageChannel();
    const say = (path) => {
      port1.close();
      done(path && { page, path });
    };
    port1.onmessage = (e) => say(words(e.data));
    setTimeout(say, ANSWER_MS, null);
    page.postMessage({ hic: "where" }, [port2]);
  });

/** In a page that's there, which goes on without loading anew, so that nothing typed is lost; else in a new one. */
async function open(path) {
  const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const there = (await Promise.all(pages.filter((p) => p.frameType !== "nested").map(whereIs))).filter(Boolean);
  // They come with the one that was used last first.
  const best = there.find((t) => t.path === path) || there[0];
  if (!best) return self.clients.openWindow(path);
  if (best.path !== path) best.page.postMessage({ hic: "open", path });
  return best.page.focus();
}
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(open(ownPath(e.notification.data && e.notification.data.path)));
});

/** The browser gave this device another address, or ended it: the server learns the new one, if it still knows this device. */
async function renew(e) {
  const push = self.registration.pushManager;
  const quit = async () => {
    const s = e.newSubscription || (await push.getSubscription());
    if (s) await s.unsubscribe();
  };
  const res = await fetch("/api/notifications", { cache: "no-store" });
  if (res.status === 401) return quit();
  if (!res.ok) return;
  const { key, devices } = await res.json();
  const here = devices.find((d) => d.here);
  if (!here) return quit();
  const now = e.newSubscription || (await push.getSubscription()) || (await push.subscribe({ userVisibleOnly: true, applicationServerKey: key }));
  const { endpoint, keys } = now.toJSON();
  await fetch("/api/notifications/devices", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ endpoint, keys, name: here.name }) });
}
self.addEventListener("pushsubscriptionchange", (e) => e.waitUntil(renew(e)));
