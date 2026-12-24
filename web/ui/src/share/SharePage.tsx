// The page at a shared link, /s/<token>: one file or artifact, for people with or without an account. It stands outside the app: it
// asks the server for nothing but the file. The file is someone else's, so it's shown the way files always are: a page in
// the sandboxed frame, a document through the same Markdown as answers, a drawing as an image, anything else as text.

import { InlineCodeCopy } from "@/components/CopyCode";
import { LinkDialogHost } from "@/components/LinkDialog";
import { ChooseOwnPassword, EntryPage, SignIn, WIDE } from "@/components/SignIn";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import { CodeText, CopyTool, Drawing, Fits, More, Page, Tool, ViewSwitch } from "@/files/FileView";
import { hasPreview, kindOf } from "@/files/model";
import { saveFile } from "@/files/text";
import { useIsMobile } from "@/hooks/use-mobile";
import { goSignIn } from "@/google/trip";
import { checkSession, googleSignIn, useSession } from "@/lib/session";
import { MessageResponse } from "@/components/ai-elements/message";
import { DownloadIcon, RotateCwIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { downloadShared, type Opened, openShared, type SharedFile, tokenIn } from "./data";
import "./share.css";

/** Coming back to the tab asks again whether the link still works, at most this often. */
const AGAIN_MS = 15_000;

export function SharePage() {
  const token = tokenIn(window.location.pathname);
  const [now, setNow] = useState<Opened | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const session = useSession();
  const load = useCallback(() => openShared(token).then(setNow), [token]);
  useEffect(() => void load(), [load]);
  useEffect(() => {
    document.title = now?.kind === "file" ? now.file.title || now.file.name : now ? "Not available" : "";
  }, [now]);

  // Whoever may not see it any more doesn't go on seeing it. A newer version waits for the next visit.
  const showing = now?.kind === "file";
  const last = useRef(performance.now());
  const check = useCallback(async () => {
    last.current = performance.now();
    const r = await openShared(token);
    if (r.kind === "closed") setNow(r);
  }, [token]);
  useEffect(() => {
    if (!showing) return;
    const look = () => !document.hidden && performance.now() - last.current > AGAIN_MS && void check();
    document.addEventListener("visibilitychange", look);
    window.addEventListener("focus", look);
    return () => {
      document.removeEventListener("visibilitychange", look);
      window.removeEventListener("focus", look);
    };
  }, [showing, check]);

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
  if (now.kind === "file") return <Shared token={token} file={now.file} onGone={() => void check()} />;
  if (session.kind === "in") return <ChooseOwnPassword user={session.user} />;
  if (now.kind === "failed") {
    return (
      <EntryPage face="asleep" title="This can't be shown right now" text={now.message}>
        <Button variant="outline" className={WIDE} onClick={() => void load()}>Try again</Button>
      </EntryPage>
    );
  }
  if (signingIn) return <SignIn title="Sign in to open it" />;
  return now.signedIn ? (
    <EntryPage face="sad" title="This isn't available" text="The link may be wrong or turned off, or it isn't shared with your account." />
  ) : (
    <EntryPage face="sad" title="This isn't available" text="The link may be wrong or turned off. If it was shared with you, sign in to open it.">
      <Button variant="outline" className={WIDE} onClick={() => void signIn()}>Sign in</Button>
    </EntryPage>
  );
}

function Shared({ token, file: { name, title, content }, onGone }: { token: string; file: SharedFile; onGone: () => void }) {
  const compact = useIsMobile();
  const preview = hasPreview(name);
  const [code, setCode] = useState(!preview);
  const [reloads, setReloads] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(null), 4000);
    return () => window.clearTimeout(t);
  }, [notice]);
  const kind = kindOf(name);
  const save = async () => {
    if ((await downloadShared(token)) !== null) return void saveFile(name, content);
    setNotice("Couldn't download it");
    onGone();
  };
  const again = kind === "page" && !code ? () => setReloads((n) => n + 1) : null;
  const viewSwitch = preview && <ViewSwitch code={code} disabled={false} compact={compact} onCode={setCode} />;
  return (
    <TooltipProvider delayDuration={400}>
      <main className="file-view shared-page" data-compact={compact || undefined}>
        <header className="file-head">
          {!compact && viewSwitch}
          <div className="file-name">
            <h1 className="file-name-title" title={title || name}>{title || name}</h1>
            {title && (compact ? <span className="file-name-line truncate">{name}</span> : <Fits>{name}</Fits>)}
          </div>
          {compact ? (
            <>
              {viewSwitch}
              <More text={content} name={name} reload={again} save={() => void save()} />
            </>
          ) : (
            <>
              {again && <Tool label="Start again" onClick={again}><RotateCwIcon className="size-4" /></Tool>}
              <CopyTool text={content} />
              <Tool label="Download" onClick={() => void save()}><DownloadIcon className="size-4" /></Tool>
            </>
          )}
        </header>
        <div className="file-body">
          {code ? <CodeText path={name} text={content} />
            : kind === "page" ? <Page key={reloads} chatId={token} incognito path={name} id={token} html={content} onCode={() => setCode(true)} />
            : kind === "drawing" ? <Drawing text={content} name={name} />
            : <div className="thin-scroll file-scroll"><div className="file-doc text-content"><MessageResponse>{content}</MessageResponse></div></div>}
        </div>
      </main>
      <InlineCodeCopy />
      <LinkDialogHost />
      {notice && <div role="status" className="fixed bottom-8 left-1/2 z-50 -translate-x-1/2 rounded-full bg-foreground px-4 py-2 text-background shadow-lg">{notice}</div>}
    </TooltipProvider>
  );
}
