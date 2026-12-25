// Who is signed in, for the whole page. The server decides; this follows it: when a session ends (here, on another
// device, or by itself) the app makes room for the sign-in page, and what was typed is kept for the same person.

import { useSyncExternalStore } from "react";
import { type Account, api, type FirebaseConfig, onSignedOut, type Setup } from "./api";
import { dropDraft } from "./draft";
import { belongsTo, keptFor } from "./personal";
import { reloadPrefs } from "./prefs";
import { forgetWidgets } from "@/widgets/state";
import { unsubscribe } from "@/notifications/device";

export type Session =
  | { kind: "loading" }
  | { kind: "unreachable"; message: string }
  /** `until`: when setup closes, in performance.now() time. */
  | { kind: "out"; product: string; setup: Setup["state"]; until: number }
  | { kind: "in"; product: string; user: Account }
  /** It ended while the page was open. `user`: whose it was. */
  | { kind: "ended"; product: string; user: Account };

let now: Session = { kind: "loading" };
const listeners = new Set<() => void>();
const set = (s: Session) => {
  now = s;
  listeners.forEach((l) => l());
};
export const useSession = (): Session =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => now,
  );
let google: FirebaseConfig | null = null;
/** People sign in with Google here (known once the server was asked); null: with a password. */
export const googleSignIn = () => google;
export const sessionEnded = () => now.kind === "ended";

/** Starts the page over, without what it still holds of the person before. */
function startOver(to?: string) {
  forgetWidgets();
  if (to) window.location.replace(to);
  else window.location.reload();
}

const productNow = () => ("product" in now ? now.product : "");

/** Someone is signed in: after the page loaded, or from a form. */
export function entered(user: Account, product = productNow()) {
  if (now.kind === "ended" && now.user.id !== user.id) {
    belongsTo(user.id);
    startOver("/");
    return;
  }
  if (now.kind !== "ended") dropDraft();
  if (belongsTo(user.id)) reloadPrefs();
  set({ kind: "in", product, user });
}

let checkedAt = 0;
/** Asks the server who is signed in. */
export async function checkSession(): Promise<void> {
  checkedAt = Date.now();
  try {
    const s = await api.session();
    google = s.google ?? null;
    if (s.user) {
      if (now.kind === "in" && now.user.id !== s.user.id) return startOver(); // someone else, in another tab
      entered(s.user, s.product);
    } else if (now.kind === "in") set({ kind: "ended", product: s.product, user: now.user });
    else if (now.kind !== "ended") set({ kind: "out", product: s.product, setup: s.setup.state, until: performance.now() + (s.setup.state === "open" ? s.setup.secondsLeft * 1000 : 0) });
  } catch (err) {
    if (now.kind === "loading" || now.kind === "unreachable") set({ kind: "unreachable", message: (err as Error).message });
  }
}

/** Leaves on this device (or on all). Throws when the server can't be reached: the session would still be there. */
export async function leave(everywhere = false) {
  await (everywhere ? api.signOutEverywhere() : api.signOut());
  belongsTo(null);
  // The server has forgotten this device; the browser forgets the server too, but nobody waits long for it.
  await Promise.race([unsubscribe().catch(() => {}), new Promise((r) => setTimeout(r, 1500))]);
  startOver("/");
}

if (typeof window !== "undefined") {
  onSignedOut(() => now.kind === "in" && set({ kind: "ended", product: now.product, user: now.user }));
  // Another tab signed out or in.
  window.addEventListener("storage", (e) => {
    if ((e.key === "account" || e.key === null) && keptFor() !== ("user" in now ? now.user.id : null)) startOver();
  });
  // Back to this page after leaving it: the browser may show it as it was, for whoever that was.
  window.addEventListener("pageshow", (e) => {
    const kept = keptFor();
    if (e.persisted && kept !== undefined && kept !== ("user" in now ? now.user.id : null)) startOver();
  });
  const look = () => {
    // The page of a shared file never asks, and the app does so by itself when it starts.
    if (now.kind === "loading") return;
    if (!document.hidden && Date.now() - checkedAt > (now.kind === "in" ? 60_000 : 2_000)) void checkSession();
  };
  document.addEventListener("visibilitychange", look);
  window.addEventListener("focus", look);
}
