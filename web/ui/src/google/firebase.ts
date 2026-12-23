// Google's window, through Firebase. A chunk of its own that only the sign-in page loads (SignInPage.tsx). What comes out is
// one ID token, which goes to our server; after that a session like any other counts. Firebase itself keeps nothing: its
// state is in memory, it's signed out right after, and the page is left.

import { type FirebaseConfig } from "@/lib/api";
import { initializeApp } from "@firebase/app";
import { type Auth, browserPopupRedirectResolver, GoogleAuthProvider, initializeAuth, inMemoryPersistence, signInWithPopup, signOut } from "@firebase/auth";

let auth: Auth | null = null;

/** Before the button is pressed: some browsers only open a window right at the press, so all must be ready by then. */
export function prepare(config: FirebaseConfig): Auth {
  if (!auth) {
    auth = initializeAuth(initializeApp(config), { persistence: inMemoryPersistence, popupRedirectResolver: browserPopupRedirectResolver });
    auth.useDeviceLanguage();
  }
  return auth;
}

/** Opens the window. Throws an error with a Firebase `code`. Asking again gives up the first time. */
export async function askGoogle(config: FirebaseConfig): Promise<{ token: string; email: string }> {
  const a = prepare(config);
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" }); // else someone with one account could never choose another
  const { user } = await signInWithPopup(a, provider);
  try {
    return { token: await user.getIdToken(), email: user.email ?? "" };
  } finally {
    await signOut(a);
  }
}
