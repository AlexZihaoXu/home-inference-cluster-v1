// What to say when Google's window didn't lead to a sign-in.

export interface Trouble {
  text: string;
  /** Nothing is wrong: they closed it. */
  calm?: boolean;
}

export function troubleOf(err: unknown): Trouble {
  const code = (err as { code?: unknown } | null)?.code;
  switch (typeof code === "string" ? code.replace(/^auth\//, "") : "") {
    case "popup-blocked":
      return { text: "Your browser blocked Google's window. Allow pop-ups for this page, then try again." };
    case "popup-closed-by-user":
    case "cancelled-popup-request":
    case "user-cancelled":
      return { text: "Google's window was closed before you were signed in.", calm: true };
    case "network-request-failed":
    case "timeout":
    case "internal-error": // also when their script didn't load
      return { text: "Can't reach Google. Check your connection, and that no ad blocker is in the way, then try again." };
    case "web-storage-unsupported":
      return { text: "Your browser blocks what Google's window needs. Allow cookies for this page, then try again." };
    case "unauthorized-domain":
    case "operation-not-allowed":
    case "configuration-not-found":
    case "invalid-api-key":
      return { text: "Signing in with Google isn't set up for this address yet. Tell the admin." };
    case "too-many-requests":
      return { text: "Google wants you to wait a moment. Then try again." };
    case "user-disabled":
      return { text: "This account can't be used here. Try another one, or ask the admin." };
    default:
      return { text: "That didn't work. Try again." };
  }
}
/** The code for Google's window didn't load. */
export const NOT_LOADED: Trouble = { text: "Part of this page didn't load. Check your connection, then reload it." };
