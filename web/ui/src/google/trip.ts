// The way to the page with Google's button, and back. It is a document of its own: only its headers let Google's script in
// (server: app.ts, signInCsp), and that script is gone once the browser goes on to the app.
//
// Where to go back to waits in this tab's storage, not in the page's address: Firebase tells Google's window that address, and
// the one of a shared file is all it takes to open it. It also means that nobody can write a link that leads elsewhere.

export const SIGN_IN_PATH = "/sign-in";
const KEY = "sign-in";

export interface Trip {
  /** Where to go after signing in. */
  to: string;
  /** A session ended while its page was open. */
  ended: boolean;
}

/** Only ever an address on this site, and not the sign-in page itself. */
export function readTrip(raw: string | null, origin: string): Trip {
  try {
    const { to, ended } = JSON.parse(raw ?? "{}") as { to?: unknown; ended?: unknown };
    const u = new URL(typeof to === "string" ? to : "/", origin);
    const path = u.pathname + u.search + u.hash;
    // Not "//other.example", which would be another site, nor what isn't a path at all (a blob: address has our origin too).
    if (u.origin === origin && u.pathname !== SIGN_IN_PATH && /^\/(?!\/)/.test(path)) return { to: path, ended: ended === true };
  } catch {
    // not ours
  }
  return { to: "/", ended: false };
}

export function tripNow(): Trip {
  try {
    return readTrip(sessionStorage.getItem(KEY), window.location.origin);
  } catch {
    return { to: "/", ended: false }; // storage is blocked
  }
}

/** Leaves this page for the one with the button. The way back is where one is now. */
export function goSignIn(ended = false) {
  const { pathname, search, hash } = window.location;
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ to: pathname + search + hash, ended }));
  } catch {
    // storage is blocked: back to the start then
  }
  window.location.replace(SIGN_IN_PATH);
}

/** Signed in: on to where one was. */
export function goBack(to: string) {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // storage is blocked
  }
  window.location.replace(to);
}
