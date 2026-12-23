// The page to sign in with Google, /sign-in: one button, which opens Google's window. Whoever isn't on the list hears so,
// with the address they used, and can try another account.

import { Face, type Mood } from "@/components/Face";
import { Unreachable, WIDE } from "@/components/SignIn";
import { Button } from "@/components/ui/button";
import { api, ApiError, type FirebaseConfig } from "@/lib/api";
import { belongsTo, keptFor } from "@/lib/personal";
import { checkSession, googleSignIn, useSession } from "@/lib/session";
import { setTabTitle } from "@/lib/tab-title";
import { cn } from "@/lib/utils";
import { LoaderIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Dots } from "./Dots";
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

  const no = unlisted !== null;
  const line = now === "window" ? "Go on in Google's window. If you don't see it, press the button again." : now === "server" ? "Signing you in…" : (trouble?.text || (no ? "" : "Only people on the list can sign in."));
  const loud = now === "idle" && !!trouble?.text && !trouble.calm;
  return (
    <Screen
      face={no ? "sad" : "awake"}
      title={no ? "You're not on the list" : ended ? "Sign in to go on" : `Welcome to ${product}`}
      text={no ? <><strong className="font-semibold break-words text-foreground">{unlisted || "This account"}</strong> can&apos;t sign in here. Ask the admin to add it, or use another account.</> : ended ? "Your session has ended. What you typed is kept." : "Chat and code with an AI that runs at home."}
    >
      <Button className={cn(WIDE, "gap-3 bg-foreground text-background hover:bg-foreground/88 disabled:opacity-80")} aria-busy={now !== "idle"} disabled={now === "server"} onClick={() => void start()}>
        <span className="grid size-[18px] place-items-center">{now === "idle" ? <GoogleIcon className="size-[18px]" /> : <LoaderIcon className="size-[18px] animate-spin" aria-hidden />}</span>
        {no ? "Use another account" : "Continue with Google"}
      </Button>
      <p key={line} role={loud ? "alert" : "status"} className={cn("mt-4 min-h-10 animate-in text-center text-[14px] leading-5 text-pretty duration-200 fade-in-0 motion-reduce:animate-none", loud ? "text-destructive" : "text-muted-foreground")}>
        {line}
      </p>
    </Screen>
  );
}

/** In the middle of the page. The line below the button always has its room, so nothing moves when it changes. */
function Screen({ face, title, text, children }: { face: Mood; title: string; text: ReactNode; children: ReactNode }) {
  return (
    <>
      <Dots />
      <main className="relative mx-auto flex min-h-dvh w-full max-w-[400px] flex-col justify-center px-5 pt-8 pb-[max(2rem,7dvh)]">
        <div key={title} className="animate-in duration-500 fade-in-0 slide-in-from-bottom-2 motion-reduce:animate-none">
          <Face mood={face} className="mx-auto size-[92px]" />
          <h1 className="mt-7 text-center font-serif text-[2.5rem] leading-[1.15] tracking-tight text-balance">{title}</h1>
          <p className="mt-3 text-center text-[16px] leading-6 text-pretty text-muted-foreground">{text}</p>
        </div>
        <div className="mt-9">{children}</div>
      </main>
    </>
  );
}
