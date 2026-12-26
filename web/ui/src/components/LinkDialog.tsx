// The dialog before opening a link from a reply (INF-1 r10), in place of Streamdown's own: that one had no
// open/close animation, a backdrop with role="button" (a pointer cursor over the whole screen) and a
// "Copy link" that failed silently on plain HTTP. This one is our Dialog, like Rename and Delete.
//
// Streamdown renders its modal next to each link, so it would vanish with the link: when a finished
// thought folds, when the reply's steps fold, or when a streaming reply re-renders. So the link only
// asks (LinkDialogRequest, through linkSafety.renderModal) and one LinkDialogHost, mounted in App, shows
// the dialog. It stays mounted while it closes, so the close animation plays.
//
// A link to download a file of one's own (/d/…) isn't external: it downloads at once.

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { downloadIn, startDownload } from "@/downloads/data";
import { copyText } from "@/lib/clipboard";
import { hostOf } from "@/lib/steps";
import { CheckIcon, CopyIcon } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

type State = { open: boolean; url: string; onClose: (() => void) | null };
let state: State = { open: false, url: "", onClose: null };
let returnTo: HTMLElement | null = null;
const listeners = new Set<() => void>();
const set = (s: State) => {
  state = s;
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** Open the dialog for a URL from anywhere (the source chips). */
export function openLinkDialog(url: string) {
  returnTo = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  set({ open: true, url, onClose: null });
}

/** What Streamdown renders for each link (renderModal): asks the host to open when the link is clicked. */
export function LinkDialogRequest({ url, isOpen, onClose }: { url: string; isOpen: boolean; onClose: () => void; onConfirm?: () => void }) {
  useEffect(() => {
    const token = isOpen && downloadIn(url);
    if (token) {
      onClose();
      void startDownload(token);
    } else if (isOpen) {
      // Where the focus goes back to on close: the link (Radix can't tell, the dialog isn't its trigger's).
      returnTo = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      set({ open: true, url, onClose });
    }
    // Only on opening: the host closes it, and tells the link through onClose.
  }, [isOpen]);
  return null;
}

export function LinkDialogHost() {
  const { open, url, onClose } = useSyncExternalStore(subscribe, () => state);
  const openButton = useRef<HTMLButtonElement>(null);
  const [copied, setCopied] = useState<"idle" | "ok" | "fail">("idle");
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    if (open) setCopied("idle");
  }, [open, url]);

  const close = () => {
    set({ ...state, open: false });
    onClose?.(); // the link's own "open" flag, so the next click opens again
  };
  const copy = () => {
    // Straight from the click: the plain-HTTP fallback needs the click's user activation.
    void copyText(url).then((ok) => {
      setCopied(ok ? "ok" : "fail");
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied("idle"), 1500);
    });
  };
  const openLink = () => {
    window.open(url, "_blank", "noopener,noreferrer");
    close();
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent
        className="rounded-2xl sm:max-w-md"
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          openButton.current?.focus();
        }}
        onCloseAutoFocus={(e) => {
          // Back to the link if it's still there (a thought that folded meanwhile took it away).
          if (returnTo?.isConnected) {
            e.preventDefault();
            returnTo.focus({ preventScroll: true });
          }
          returnTo = null;
        }}
      >
        <DialogHeader>
          <DialogTitle>Open external link?</DialogTitle>
          <DialogDescription>
            This opens <span className="font-medium break-all text-foreground">{hostOf(url)}</span> in a new tab.
          </DialogDescription>
        </DialogHeader>
        <p className="max-h-[6.5rem] overflow-y-auto rounded-lg bg-muted px-3 py-2 font-mono text-[13px] leading-5 break-all text-muted-foreground">
          {url}
        </p>
        <DialogFooter>
          <Button variant="outline" className="rounded-full" onClick={copy}>
            {copied === "ok" ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
            {copied === "ok" ? "Copied" : copied === "fail" ? "Couldn't copy" : "Copy link"}
          </Button>
          <Button ref={openButton} className="rounded-full" onClick={openLink}>
            Open link
          </Button>
        </DialogFooter>
        <span className="sr-only" aria-live="polite">
          {copied === "ok" ? "Link copied" : copied === "fail" ? "Couldn't copy the link" : ""}
        </span>
      </DialogContent>
    </Dialog>
  );
}
