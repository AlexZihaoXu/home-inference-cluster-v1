// The window for sharing a file (INF-6) or an artifact (INF-24): who may open it, the link, and turning it off. Every choice
// applies at once.

import { useCopy } from "@/components/CopyCode";
import { FIELD } from "@/components/fields";
import { ScrollFade } from "@/components/ScrollFade";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent } from "@/components/ui/collapsible";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent } from "@/components/ui/popover";
import { api, type Person } from "@/lib/api";
import { untilLabel } from "@/lib/time";
import { cn } from "@/lib/utils";
import { useApp } from "@/state";
import { CheckIcon, CopyIcon, GlobeIcon, LockIcon, UsersRoundIcon, XIcon, type LucideIcon } from "lucide-react";
import { Popover as PopoverPrimitive, Switch } from "radix-ui";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { type Access, behind, linkOf, type Share, shares, type Subject } from "./data";
import "./share.css";

export interface ShareWindowProps {
  open: boolean;
  onClose: () => void;
  /** What it's called for people. */
  name: string;
  of: Subject;
  share: Share | null;
  /** Links for anyone are allowed here. */
  publicLinks: boolean;
  onShare: (s: Share | null) => void;
  /** What this shows isn't so any more (changed in another tab, say). */
  onStale: () => void;
}

export function ShareWindow(p: ShareWindowProps) {
  const back = useRef<Element | null>(null);
  return (
    <Dialog open={p.open} onOpenChange={(o) => !o && p.onClose()}>
      <DialogContent
        className="share-window thin-scroll rounded-2xl sm:max-w-md"
        onOpenAutoFocus={(e) => {
          // The window itself: its first button turns the link off.
          e.preventDefault();
          back.current = document.activeElement;
          (e.currentTarget as HTMLElement).focus();
        }}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          if (back.current?.isConnected) (back.current as HTMLElement).focus({ preventScroll: true });
        }}
      >
        <DialogHeader>
          <DialogTitle className="pr-6 text-left leading-snug [overflow-wrap:anywhere]">Share “{p.name}”</DialogTitle>
          <DialogDescription className="text-left">{words(p)}</DialogDescription>
        </DialogHeader>
        <Choices {...p} />
      </DialogContent>
    </Dialog>
  );
}

const words = ({ of, share }: ShareWindowProps) => (of.kind === "file" ? "Others see the file as it is when you share it. Later changes only show when you update the link."
  : share?.artifact && share.version !== null ? `Others see version ${share.version}, also when there are newer ones.`
  : "Others always see the newest version, also when pi or a chat changes it.");

function Choices({ of, share, publicLinks, onShare, onStale }: ShareWindowProps) {
  const [error, setError] = useState<string | null>(null);
  /** The choice that is on its way: shown at once. */
  const [going, setGoing] = useState<Access | "off" | null>(null);
  const [updating, setUpdating] = useState(false);
  // What folds away goes on showing what it showed.
  const last = useRef(share);
  if (share) last.current = share;
  const it = share ?? last.current;
  const there = of.kind === "artifact" || of.file !== null;
  const at = going ?? share?.access ?? "off";

  const act = async (what: () => Promise<Share | null>) => {
    setError(null);
    try {
      onShare(await what());
    } catch (err) {
      setError((err as Error).message);
      onStale();
    }
  };
  const choose = async (to: Access | "off") => {
    if (going || to === at || (!share && !there)) return;
    setGoing(to);
    await act(async () => {
      if (to === "off") return share && (await shares.end(share.id)), null;
      return (share ? await shares.change(share.id, { access: to }) : of.kind === "file" ? await shares.start(of.chatId, of.file!, to) : await shares.startArtifact(of.id, to)).share;
    });
    setGoing(null);
  };
  const update = async () => {
    setUpdating(true);
    await act(async () => (await shares.change(share!.id, of.kind === "file" ? { file: of.file! } : { version: of.version })).share);
    setUpdating(false);
  };
  const paused = share?.access === "anyone" && !publicLinks;
  // What it says stays while it folds away.
  const note = behind(share, of);
  const said = useRef(note);
  if (note) said.current = note;
  return (
    <div className="min-w-0">
      <div role="group" aria-label="Who can open it" className="share-choices">
        <Choice on={at === "off"} Icon={LockIcon} title="Only you" text={share ? "Turns the link off for good" : "Not shared"} onClick={() => void choose("off")} />
        <Choice on={at === "people"} Icon={UsersRoundIcon} title="Chosen people" text="They sign in to open it" onClick={() => void choose("people")} />
        <Choice on={at === "anyone"} Icon={GlobeIcon} title="Anyone with the link" text={publicLinks ? "No sign-in needed" : paused ? "Turned off by the admin, so it only opens for you" : "Turned off by the admin"} disabled={!publicLinks && at !== "anyone"} onClick={() => void choose("anyone")} />
      </div>
      <Fold open={share?.access === "people"}>{it && <People share={it} onShare={onShare} onStale={onStale} />}</Fold>
      {of.kind === "artifact" && <Fold open={!!share}>{it?.artifact && <Turn title={`Stay on version ${it.version ?? of.version}`} text="Later changes don't show" on={it.version !== null} onChange={(to) => act(async () => (await shares.change(it.id, { version: to ? of.version : null })).share)} />}</Fold>}
      <Fold open={!!note}>
        <div className="share-note">
          <span className="min-w-0 flex-1">{said.current}</span>
          <Button variant="outline" className="h-8 rounded-full bg-transparent px-3.5" disabled={updating} onClick={() => void update()}>Update</Button>
        </div>
      </Fold>
      <Fold open={!!share}>{it && <Turn title="Turn off after 24 hours" text={it.until === null ? "It stays until you turn it off" : `The link works until ${untilLabel(it.until)}`} on={it.until !== null} onChange={(to) => act(async () => (await shares.change(it.id, { hours: to ? 24 : null })).share)} />}</Fold>
      <Fold open={!!share}>{it && <LinkBox url={linkOf(it)} />}</Fold>
      {error && <p role="alert" className="pt-3 text-[13px] leading-[18px] text-destructive">{error}</p>}
    </div>
  );
}

/** One thing about the link that is on or off. */
function Turn({ title, text, on: is, onChange }: { title: string; text: string; on: boolean; onChange: (to: boolean) => Promise<void> }) {
  const id = useId();
  /** The choice that is on its way: shown at once. */
  const [going, setGoing] = useState<boolean | null>(null);
  const on = going ?? is;
  return (
    <div className="share-stay">
      <div className="min-w-0">
        <div id={id} className="text-[14px] leading-5 font-medium">{title}</div>
        <div className="text-[13px] leading-[18px] text-muted-foreground">{text}</div>
      </div>
      <Switch.Root
        className="wg-switch" checked={on} aria-labelledby={id}
        onCheckedChange={(to) => {
          if (going !== null) return;
          setGoing(to);
          void onChange(to).finally(() => setGoing(null));
        }}
      >
        <Switch.Thumb className="wg-switch-thumb" />
      </Switch.Root>
    </div>
  );
}

/** Slides open and closed. Wider than the content by the focus rings, which would be cut off meanwhile. */
const Fold = ({ open, children }: { open: boolean; children: ReactNode }) => (
  <Collapsible open={open}>
    <CollapsibleContent className="fold -mx-1"><div className="px-1 pt-4 pb-1 -mb-1">{children}</div></CollapsibleContent>
  </Collapsible>
);

/** Not radio buttons: with those the arrow keys would choose, and so turn links on and off on the way. */
function Choice({ on, Icon, title, text, disabled, onClick }: { on: boolean; Icon: LucideIcon; title: string; text: string; disabled?: boolean; onClick: () => void }) {
  return (
    <button type="button" className="share-choice" aria-pressed={on} disabled={disabled} onClick={onClick}>
      <span className="share-choice-icon"><Icon className="size-[18px]" strokeWidth={1.75} aria-hidden /></span>
      <span className="min-w-0 flex-1">
        <span className="block text-[14px] leading-5 font-medium">{title}</span>
        <span className="block text-[13px] leading-[18px] text-muted-foreground">{text}</span>
      </span>
      <CheckIcon className={cn("size-[18px] shrink-0 transition-opacity duration-150", !on && "opacity-0")} aria-hidden />
    </button>
  );
}

function LinkBox({ url }: { url: string }) {
  const [copied, copy] = useCopy();
  const field = useRef<HTMLInputElement>(null);
  const Icon = copied === "ok" ? CheckIcon : CopyIcon;
  useEffect(() => {
    if (copied === "fail") field.current?.select(); // then Ctrl+C does it
  }, [copied]);
  return (
    <div className="share-link">
      <input ref={field} readOnly value={url} aria-label="Link" onClick={(e) => e.currentTarget.select()} />
      <Button type="button" className="h-9 shrink-0 rounded-full px-4 has-[>svg]:px-3.5" onClick={() => copy(url)}>
        <Icon aria-hidden />
        <span aria-live="polite">{copied === "ok" ? "Copied" : copied === "fail" ? "Couldn't copy" : "Copy link"}</span>
      </Button>
    </div>
  );
}

function People({ share, onShare, onStale }: { share: Share; onShare: (s: Share) => void; onStale: () => void }) {
  const { user } = useApp();
  const admin = user.role === "admin";
  // Admins see all accounts anyway, so they can pick by name. Everyone else types the address, and isn't told whether it
  // has an account.
  const [known, setKnown] = useState<Person[] | null>(null);
  useEffect(() => {
    if (admin) api.people().then((r) => setKnown(r.people), () => {});
  }, [admin]);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [focused, setFocused] = useState(false);
  const [active, setActive] = useState(0);
  const field = useRef<HTMLInputElement>(null);
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const q = text.trim().toLowerCase();
  const found = q && known ? known.filter((p) => p.id !== user.id && !share.people.some((x) => same(x.email, p.email)) && (p.email.toLowerCase().includes(q) || p.name.toLowerCase().includes(q))).slice(0, 5) : [];
  const listed = focused && found.length > 0;
  const pick = Math.min(active, found.length - 1);

  const add = async (email: string) => {
    if (busy || !email.trim()) return;
    setBusy(true);
    try {
      onShare((await shares.addPerson(share.id, email)).share);
      setText("");
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
    setBusy(false);
    field.current?.focus();
  };
  const remove = async (id: string) => {
    try {
      onShare((await shares.removePerson(share.id, id)).share);
      setError(null);
      field.current?.focus({ preventScroll: true });
    } catch (err) {
      setError((err as Error).message);
      onStale();
    }
  };
  return (
    <div>
      <form
        className="flex gap-2"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void add(listed && !text.includes("@") ? found[pick]!.email : text);
        }}
      >
        <Popover open={listed}>
          <PopoverPrimitive.Anchor asChild>
            <div className="min-w-0 flex-1">
              <Input
                ref={field}
                type={admin ? "text" : "email"}
                inputMode="email"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={254}
                value={text}
                placeholder={admin ? "Name or email" : "Email address"}
                aria-label={admin ? "Name or email" : "Email address"}
                aria-invalid={!!error}
                aria-describedby="share-people-note"
                className={cn(FIELD, "h-10")}
                onChange={(e) => {
                  setText(e.target.value);
                  setError(null);
                  setActive(0);
                }}
                onFocus={() => setFocused(true)}
                onBlur={() => setFocused(false)}
                onKeyDown={(e) => {
                  if (!listed) return;
                  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                    e.preventDefault();
                    setActive((pick + (e.key === "ArrowDown" ? 1 : found.length - 1)) % found.length);
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    setFocused(false);
                  }
                }}
              />
            </div>
          </PopoverPrimitive.Anchor>
          <PopoverContent align="start" className="w-(--radix-popover-trigger-width) p-1.5" onOpenAutoFocus={(e) => e.preventDefault()} onCloseAutoFocus={(e) => e.preventDefault()}>
            {found.map((p, i) => (
              // On the press: a click would come after the field has lost the focus, and the list with it.
              <button key={p.id} type="button" tabIndex={-1} className={cn("block w-full rounded-[10px] px-2.5 py-1.5 text-left", i === pick && "bg-accent")} onPointerMove={() => setActive(i)} onPointerDown={(e) => { e.preventDefault(); void add(p.email); }}>
                <span className="block truncate text-[14px] leading-5">{p.name}</span>
                <span className="block truncate text-[13px] leading-[18px] text-muted-foreground">{p.email}</span>
              </button>
            ))}
          </PopoverContent>
        </Popover>
        <Button type="submit" variant="outline" className="h-10 rounded-full px-4" disabled={busy || !text.trim()}>Add</Button>
      </form>
      <p id="share-people-note" role={error ? "alert" : undefined} className={cn("mt-1.5 text-[13px] leading-[18px]", error ? "text-destructive" : "text-muted-foreground", listed && "invisible")}>
        {error ?? (admin ? "People with an account here." : "The address they sign in with here.")}
      </p>
      {share.people.length > 0 && (
        <ScrollFade from="from-dialog" className="mt-2 max-h-[176px]">
          <ul>
            {share.people.map((p) => {
              const who = known?.find((k) => same(k.email, p.email));
              return (
                <li key={p.id} className="share-person">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px] leading-5" title={p.email}>{who?.name ?? p.email}</span>
                    {(who || known) && <span className="block truncate text-[13px] leading-[18px] text-muted-foreground">{who ? (who.disabled ? `${p.email}, disabled` : p.email) : "No account with this address yet"}</span>}
                  </span>
                  <Button variant="ghost" size="icon-sm" className="shrink-0 text-muted-foreground hover:text-foreground" aria-label={`Remove ${who?.name ?? p.email}`} onClick={() => void remove(p.id)}>
                    <XIcon />
                  </Button>
                </li>
              );
            })}
          </ul>
        </ScrollFade>
      )}
    </div>
  );
}
