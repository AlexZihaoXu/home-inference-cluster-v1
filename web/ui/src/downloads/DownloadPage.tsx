// The page at a download link, /d/<token>: it downloads the file, once one is signed in, and says so. It never shows the file.

import { ChooseOwnPassword, EntryPage, SignIn, WIDE } from "@/components/SignIn";
import { Button } from "@/components/ui/button";
import { fileSize } from "@/files/model";
import { goSignIn } from "@/google/trip";
import { checkSession, googleSignIn, useSession } from "@/lib/session";
import { untilLabel } from "@/lib/time";
import { useCallback, useEffect, useRef, useState } from "react";
import { downloadIn, findDownload, type Found, saveDownload } from "./data";

export function DownloadPage() {
  // (One that can't be right is still asked about, so that the page is the same.)
  const token = downloadIn(window.location.href) ?? "none";
  const [now, setNow] = useState<Found | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const session = useSession();
  const load = useCallback(() => findDownload(token).then(setNow), [token]);
  useEffect(() => void load(), [load]);

  const started = useRef(false);
  useEffect(() => {
    document.title = now?.kind === "file" ? now.name : "Download";
    if (now?.kind !== "file" || started.current) return;
    started.current = true;
    saveDownload(token);
  }, [now, token]);

  // Signed in here: the page starts over as that person.
  const entered = session.kind === "in" && !session.user.mustChangePassword;
  useEffect(() => {
    if (entered) window.location.reload();
  }, [entered]);

  const signIn = async () => {
    await checkSession(); // says how people sign in here
    if (googleSignIn()) goSignIn();
    else setSigningIn(true);
  };

  if (!now || entered) return null;
  if (session.kind === "in") return <ChooseOwnPassword user={session.user} />;
  switch (now.kind) {
    case "file":
      return (
        <EntryPage title="Your download has started" text={<><span className="font-medium text-foreground [overflow-wrap:anywhere]">{now.name}</span>, {fileSize(now.size)}. The link works until {untilLabel(now.until)}, only for you.</>}>
          <Button variant="outline" className={WIDE} onClick={() => saveDownload(token)}>Download again</Button>
        </EntryPage>
      );
    case "gone":
      return <EntryPage face="sad" title="This link has ended, or isn't yours" text="Download links work for 24 hours, and only for the person who got them. The file is still in its chat, unless it was deleted." />;
    case "failed":
      return (
        <EntryPage face="asleep" title="This can't be downloaded right now" text={now.message}>
          <Button variant="outline" className={WIDE} onClick={() => void load()}>Try again</Button>
        </EntryPage>
      );
    case "signed-out":
      return signingIn ? <SignIn title="Sign in to download it" /> : (
        <EntryPage title="Sign in to download it" text="This link only works for the person who got it.">
          <Button className={WIDE} onClick={() => void signIn()}>Sign in</Button>
        </EntryPage>
      );
  }
}
