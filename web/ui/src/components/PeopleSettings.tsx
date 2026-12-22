// Settings, "People" (admins only): the accounts, with disabling and removing, and invites.

import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { api, type Invite, type Person } from "@/lib/api";
import { dateTimeLabel, separatorLabel } from "@/lib/time";
import { cn } from "@/lib/utils";
import { useApp } from "@/state";
import { BanIcon, CheckIcon, CopyIcon, EllipsisIcon, LockOpenIcon, ShieldIcon, ShieldOffIcon, Trash2Icon } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { PILL } from "./AccountSettings";
import { MENU_ITEM } from "./ChatMenu";
import { useCopy } from "./CopyCode";
import { FormError, useForm } from "./fields";

type Ask = { what: "remove" | "admin"; person: Person } | null;

export function PeopleSettings() {
  const { user } = useApp();
  const [list, setList] = useState<{ people: Person[]; invites: Invite[] } | null>(null);
  const [error, setError] = useState<string | undefined>();
  const [ask, setAsk] = useState<Ask>(null);
  /** The invite just made: its link can only be shown now. */
  const [made, setMade] = useState<{ id: string; link: string } | null>(null);
  const load = useCallback(() => api.people().then(setList, (err: Error) => setError(err.message)), []);
  useEffect(() => void load(), [load]);
  const act = async (what: Promise<unknown>) => {
    setError(undefined);
    await what.catch((err: Error) => setError(err.message));
    await load();
  };
  if (!list) return <FormError>{error}</FormError>;
  return (
    <div className="animate-in duration-150 fade-in-0 motion-reduce:animate-none">
      <ul>
        {list.people.map((p) => (
          <Line
            key={p.id}
            faded={p.disabled}
            title={p.name}
            tag={p.disabled ? "Disabled" : p.role === "admin" ? "Admin" : undefined}
            text={`${p.email} · ${p.id === user.id ? "you" : p.lastUsedAt === null ? "never used" : `last used ${lastUsed(p.lastUsedAt)}`}`}
          >
            {p.id !== user.id && <PersonMenu person={p} onAsk={setAsk} change={(c) => void act(api.changePerson(p.id, c))} />}
          </Line>
        ))}
        {list.invites.map((i) => (
          <Line key={i.id} title={i.email ?? "Open invite"} tag="Invited" text={`Works once, until ${dateTimeLabel(i.expiresAt)}`}>
            <Button
              variant="outline"
              className={PILL}
              onClick={() => {
                if (made?.id === i.id) setMade(null);
                void act(api.withdrawInvite(i.id));
              }}
            >
              Withdraw
            </Button>
          </Line>
        ))}
      </ul>
      <FormError>{error}</FormError>
      <InviteForm
        made={made}
        onMade={async (m) => {
          await load(); // first, so that the list has grown when the link is scrolled to
          setMade(m);
        }}
      />
      <Confirm ask={ask} onClose={() => setAsk(null)} onYes={(a) => void act(a.what === "remove" ? api.removePerson(a.person.id) : api.changePerson(a.person.id, { role: "admin" }))} />
    </div>
  );
}

const lastUsed = (ts: number) => separatorLabel(ts).replace(/^(Today|Yesterday)/, (w) => w.toLowerCase());

function Line({ title, tag, text, faded, children }: { title: string; tag?: string; text: string; faded?: boolean; children?: ReactNode }) {
  return (
    <li className="flex min-h-[67px] items-center justify-between gap-4 border-t py-[14px]">
      <div className="min-w-0">
        <div className="flex min-w-0 items-center gap-2 text-sm leading-5 font-medium">
          <span className={cn("truncate", faded && "text-muted-foreground")}>{title}</span>
          {tag && <span className="shrink-0 rounded-full bg-muted px-2 text-[12px] leading-5 font-medium text-muted-foreground">{tag}</span>}
        </div>
        <div className="mt-0.5 truncate text-[13px] leading-[18px] text-muted-foreground" title={text}>
          {text}
        </div>
      </div>
      {children}
    </li>
  );
}

function PersonMenu({ person: p, change, onAsk }: { person: Person; change: (c: { disabled: boolean } | { role: "user" }) => void; onAsk: (a: Ask) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={`Options for ${p.name}`} className="shrink-0 text-muted-foreground data-[state=open]:bg-accent">
          <EllipsisIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-48 rounded-2xl p-1.5">
        {p.role === "admin" ? (
          <DropdownMenuItem className={MENU_ITEM} onSelect={() => change({ role: "user" })}>
            <ShieldOffIcon />
            Not an admin any more
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem className={MENU_ITEM} onSelect={() => onAsk({ what: "admin", person: p })}>
            <ShieldIcon />
            Make admin
          </DropdownMenuItem>
        )}
        <DropdownMenuItem className={MENU_ITEM} onSelect={() => change({ disabled: !p.disabled })}>
          {p.disabled ? <LockOpenIcon /> : <BanIcon />}
          {p.disabled ? "Enable" : "Disable"}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem className={cn(MENU_ITEM, "text-destructive focus:text-destructive [&_svg]:!text-destructive")} onSelect={() => onAsk({ what: "remove", person: p })}>
          <Trash2Icon />
          Remove
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Confirm({ ask, onClose, onYes }: { ask: Ask; onClose: () => void; onYes: (a: NonNullable<Ask>) => void }) {
  // While the dialog closes it goes on showing what it showed.
  const last = useRef(ask);
  if (ask) last.current = ask;
  const a = last.current;
  const name = <strong className="font-semibold text-foreground">{a?.person.name}</strong>;
  return (
    <AlertDialog open={!!ask} onOpenChange={(o) => !o && onClose()}>
      <AlertDialogContent className="rounded-2xl sm:max-w-md">
        <AlertDialogHeader>
          <AlertDialogTitle>{a?.what === "remove" ? "Remove account?" : "Make admin?"}</AlertDialogTitle>
          <AlertDialogDescription>
            {a?.what === "remove" ? (
              <>This deletes the account of {name} with all chats, images and files. It can&apos;t be undone.</>
            ) : (
              <>{name} can then invite, disable and remove people, you too.</>
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className="rounded-full">Cancel</AlertDialogCancel>
          <AlertDialogAction className={cn("rounded-full", a?.what === "remove" && "bg-destructive-solid text-white hover:bg-destructive-solid/90")} onClick={() => ask && onYes(ask)}>
            {a?.what === "remove" ? "Remove" : "Make admin"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function InviteForm({ made, onMade }: { made: { id: string; link: string } | null; onMade: (m: { id: string; link: string }) => Promise<void> }) {
  const shown = useRef<HTMLDivElement>(null);
  const [copied, copy] = useCopy();
  const { errors, busy, form } = useForm(async (v) => {
    const { invite, token } = await api.invite(v.email!);
    // The secret goes after the "#": browsers don't send that part, so it stays out of logs.
    await onMade({ id: invite.id, link: `${window.location.origin}/invite#${token}` });
    form.ref.current?.reset();
  });
  useEffect(() => shown.current?.scrollIntoView({ block: "end", behavior: "smooth" }), [made]);
  const Icon = copied === "ok" ? CheckIcon : CopyIcon;
  const field = "h-9 min-w-0 flex-1 rounded-xl px-3 text-[16px] shadow-none";
  return (
    <div className="border-t py-[14px]">
      <div className="text-sm leading-5 font-medium">Invite someone</div>
      <p className="mt-0.5 text-[13px] leading-[18px] text-muted-foreground">Makes a link that works once, for 7 days. You send it yourself.</p>
      <form {...form} className="mt-3 flex gap-2.5">
        <Input name="email" type="email" inputMode="email" autoComplete="off" aria-label="Only for this email (optional)" placeholder="Only for this email (optional)" aria-invalid={!!errors.email} className={cn(field, "md:text-sm")} />
        <Button type="submit" className="h-9 w-[104px] shrink-0 rounded-full" disabled={busy}>
          Make link
        </Button>
      </form>
      {(errors.email || errors[""]) && <div className="mt-1.5"><FormError>{errors.email ?? errors[""]}</FormError></div>}
      {made && (
        <div ref={shown} className="mt-3 scroll-mb-4 animate-in duration-200 fade-in-0 motion-reduce:animate-none">
          <div className="flex gap-2.5">
            <Input readOnly value={made.link} aria-label="Invite link" onFocus={(e) => e.currentTarget.select()} className={cn(field, "font-mono md:text-[13px]")} />
            <Button type="button" variant="outline" className="h-9 w-[104px] shrink-0 rounded-full" onClick={() => copy(made.link)}>
              <Icon aria-hidden />
              {copied === "ok" ? "Copied" : "Copy"}
            </Button>
          </div>
          <p role="status" className="mt-1.5 text-[13px] leading-[18px] text-muted-foreground">
            Copy it now: it isn&apos;t shown again.
          </p>
        </div>
      )}
    </div>
  );
}
