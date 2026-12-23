// The page to sign in with Google, /sign-in: one button, which opens Google's window. Whoever isn't on the list hears so,
// with the address they used, and can try another account.

import { EntryPage, Unreachable, WIDE } from "@/components/SignIn";
import { Button } from "@/components/ui/button";
import { api, ApiError, type FirebaseConfig } from "@/lib/api";
import { belongsTo, keptFor } from "@/lib/personal";
import { checkSession, googleSignIn, useSession } from "@/lib/session";
import { setTabTitle } from "@/lib/tab-title";
import { cn } from "@/lib/utils";
import { LoaderIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { GoogleIcon } from "./GoogleIcon";
import { goBack, type Trip, tripNow } from "./trip";
import { NOT_LOADED, type Trouble, troubleOf } from "./trouble";

export function SignInPage() {
  const s = useSession();
  const google = googleSignIn();
  const [trip] = useState(tripNow);
  useEffect(() => {
    setTabTitle("Chat");
    void checkSession();
  }, []);
  // Signed in already, here or in another tab; or this server has passwords and this page nothing to show.
  const leaving = s.kind === "in" || (s.kind === "out" && !google);
  useEffect(() => {
    if (leaving) goBack(s.kind === "in" ? trip.to : "/");
  }, [leaving]); // eslint-disable-line react-hooks/exhaustive-deps
  if (s.kind === "unreachable") return <Unreachable message={s.message} />;
  if (s.kind !== "out" || !google) return null;
  return <WithGoogle google={google} product={s.product} trip={trip} />;
}

/** "window": Google's is open. "server": ours is looking at what came back. */
type Now = "idle" | "window" | "server";

function WithGoogle({ google, product, trip: { to, ended } }: { google: FirebaseConfig; product: string; trip: Trip }) {
  const [now, setNow] = useState<Now>("idle");
  const [trouble, setTrouble] = useState<Trouble | null>(null);
  /** The address that isn't on the list. */
  const [unlisted, setUnlisted] = useState<string | null>(null);
  const tries = useRef(0);
  useEffect(() => void import("./firebase").then((f) => f.prepare(google)).catch(() => {}), [google]);

  const start = async () => {
    if (now === "server") return;
    const mine = ++tries.current; // pressing again starts over, and the time before doesn't count any more
    setTrouble(null);
    setNow("window");
    const end = (t: Trouble) => {
      if (mine !== tries.current) return;
      setTrouble(t);
      setNow("idle");
    };
    let code: typeof import("./firebase");
    try {
      code = await import("./firebase");
    } catch {
      return end(NOT_LOADED);
    }
    let got: { token: string; email: string };
    try {
      got = await code.askGoogle(google);
    } catch (err) {
      return end(troubleOf(err));
    }
    if (mine !== tries.current) return;
    setNow("server");
    try {
      const { user } = await api.signInWithGoogle(got.token);
      // Someone else than before: not to the page of the one whose session ended.
      const next = ended && keptFor() !== user.id ? "/" : to;
      belongsTo(user.id);
      goBack(next);
    } catch (err) {
      const no = err instanceof ApiError ? err : null;
      setUnlisted(no?.field === "email" ? got.email : null);
      end(no?.field === "email" ? { text: "" } : { text: no ? no.message : "Can't reach the server. Check your connection, then try again." });
    }
  };

  const button = (label: string) => (
    <>
      <Button variant="outline" className={cn(WIDE, "gap-3")} aria-busy={now !== "idle"} disabled={now === "server"} onClick={() => void start()}>
        {now === "idle" ? <GoogleIcon className="size-[18px]" /> : <LoaderIcon className="size-[18px] animate-spin" aria-hidden />}
        {label}
      </Button>
      <p role={trouble && !trouble.calm ? "alert" : "status"} className={cn("mt-4 min-h-10 text-center text-[14px] leading-5 text-pretty", trouble && !trouble.calm ? "text-destructive" : "text-muted-foreground")}>
        {now === "window" ? "Go on in Google's window. If you don't see it, press the button again." : now === "server" ? "Signing you in…" : trouble?.text}
      </p>
    </>
  );
  if (unlisted !== null) {
    return (
      <EntryPage key="no" face="sad" title="You're not on the list" text={<><strong className="font-semibold break-words text-foreground">{unlisted || "This account"}</strong> can&apos;t sign in here. Ask the admin to add it, or use another account.</>}>
        {button("Use another account")}
      </EntryPage>
    );
  }
  return (
    <EntryPage key="in" title={ended ? "Sign in to go on" : `Sign in to ${product}`} text={ended ? "Your session has ended. What you typed is kept." : undefined}>
      {button("Continue with Google")}
    </EntryPage>
  );
}
