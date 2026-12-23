// Settings, "People" (admins only): the accounts, with adding, disabling and removing, and new temporary passwords. Where
// people sign in with Google: AllowedPeople.tsx.

import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { api, type Person } from "@/lib/api";
import { googleSignIn } from "@/lib/session";
import { dayInText } from "@/lib/time";
import { cn } from "@/lib/utils";
import { useApp } from "@/state";
import { BanIcon, CheckIcon, CopyIcon, EllipsisIcon, KeyRoundIcon, KeySquareIcon, LockOpenIcon, PlusIcon, ShieldIcon, ShieldOffIcon, Trash2Icon } from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { MENU_ITEM } from "@/components/ChatMenu";
import { useCopy } from "@/components/CopyCode";
import { FormError, TextField, useForm } from "@/components/fields";
import { AllowedPeople } from "./AllowedPeople";
import { Head, Tag, useLast } from "./parts";
import { type KeysOf, PersonKeys } from "./PersonKeys";
import { PILL } from "./Row";

type Ask = { what: "remove" | "admin" | "password"; person: Person } | null;

export const PeopleSettings = () => (googleSignIn() ? <AllowedPeople /> : <WithPasswords />);

function WithPasswords() {
  const { user } = useApp();
  const [people, setPeople] = useState<Person[] | null>(null);
  const [error, setError] = useState<string | undefined>();
  const [ask, setAsk] = useState<Ask>(null);
  const [adding, setAdding] = useState(false);
  /** A temporary password just made: it can only be shown now. */
  const [made, setMade] = useState<Made | null>(null);
  /** Whose API keys are shown. */
  const [keysOf, setKeysOf] = useState<KeysOf | null>(null);
  const load = useCallback(() => api.people().then((r) => setPeople(r.people), (err: Error) => setError(err.message)), []);
  useEffect(() => void load(), [load]);
  const act = async (what: Promise<unknown>) => {
    setError(undefined);
    await what.catch((err: Error) => setError(err.message));
    await load();
  };
  const yes = ({ what, person }: NonNullable<Ask>) => {
    if (what === "remove") void act(api.removePerson(person.id));
    else if (what === "admin") void act(api.changePerson(person.id, { role: "admin" }));
    else void act(api.newTemporaryPassword(person.id).then(setMade));
  };
  return (
    <>
      <Head title="People" action={
        <Button variant="outline" className={PILL} data-setting="Add person" onClick={() => setAdding(true)}>
          <PlusIcon aria-hidden />
          Add person
        </Button>
      }>
        Who can sign in here.
      </Head>
      {error && <div className="mb-3"><FormError>{error}</FormError></div>}
      {people && <ul className="animate-in duration-150 fade-in-0 motion-reduce:animate-none">
        {people.map((p) => (
          <Line
            key={p.id}
            faded={p.disabled}
            title={p.name}
            tag={p.disabled ? "Disabled" : p.role === "admin" ? "Admin" : undefined}
            text={`${p.email} · ${p.id === user.id ? "you" : p.lastUsedAt === null ? "not signed in yet" : p.mustChangePassword ? "has a temporary password" : `last here ${dayInText(p.lastUsedAt)}`}`}
          >
            {p.id !== user.id && <PersonMenu person={p} onAsk={setAsk} onKeys={() => void act(api.keysOf(p.id).then((r) => setKeysOf({ person: p, keys: r.keys })))} change={(c) => void act(api.changePerson(p.id, c))} />}
          </Line>
        ))}
      </ul>}
      <AddPerson
        open={adding}
        onClose={() => setAdding(false)}
        onMade={(m) => {
          setAdding(false);
          setMade(m);
          void load();
        }}
      />
      <PersonKeys of={keysOf} onChange={setKeysOf} onClose={() => setKeysOf(null)} />
      <TemporaryPassword made={made} onClose={() => setMade(null)} />
      <Confirm ask={ask} onClose={() => setAsk(null)} onYes={yes} />
    </>
  );
}

/** `hint`: more, for when the pointer rests on the text. */
export function Line({ title, tag, text, hint, faded, children }: { title: string; tag?: string; text: string; hint?: string; faded?: boolean; children?: ReactNode }) {
  return (
    <li className="flex min-h-[67px] items-center justify-between gap-4 border-t py-[14px]">
      <div className="min-w-0">
        <div className="flex min-w-0 items-center gap-2 text-sm leading-5 font-medium">
          <span className={cn("truncate", faded && "text-muted-foreground")}>{title}</span>
          {tag && <Tag>{tag}</Tag>}
        </div>
        <div className="mt-0.5 truncate text-[13px] leading-[18px] text-muted-foreground" title={hint ? `${text}\n${hint}` : text}>
          {text}
        </div>
      </div>
      {children}
    </li>
  );
}

function PersonMenu({ person: p, change, onAsk, onKeys }: { person: Person; onKeys: () => void; change: (c: { disabled: boolean } | { role: "user" }) => void; onAsk: (a: Ask) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={`Options for ${p.name}`} className="shrink-0 text-muted-foreground data-[state=open]:bg-accent">
          <EllipsisIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-48 rounded-2xl p-1.5">
        <DropdownMenuItem className={MENU_ITEM} onSelect={() => onAsk({ what: "password", person: p })}>
          <KeyRoundIcon />
          New temporary password
        </DropdownMenuItem>
        <DropdownMenuItem className={MENU_ITEM} onSelect={onKeys}>
          <KeySquareIcon />
          API keys
        </DropdownMenuItem>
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
  const a = useLast(ask);
  const name = <strong className="font-semibold text-foreground">{a?.person.name}</strong>;
  const [title, text, button] =
    a?.what === "remove" ? ["Remove account?", <>This deletes the account of {name} with all chats, images and files. It can&apos;t be undone. The tokens they used stay in the totals, without the name.</>, "Remove"]
    : a?.what === "admin" ? ["Make admin?", <>{name} can then add, disable and remove people, you too.</>, "Make admin"]
    : ["Make a new temporary password?", <>The old password of {name} stops working and all their devices are signed out. You get a temporary one to pass on. Their API keys don&apos;t work until they have chosen their own.</>, "Make password"];
  return (
    <AlertDialog open={!!ask} onOpenChange={(o) => !o && onClose()}>
      <AlertDialogContent className="rounded-2xl sm:max-w-md">
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{text}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className="rounded-full">Cancel</AlertDialogCancel>
          <AlertDialogAction className={cn("rounded-full", a?.what === "remove" && "bg-destructive-solid text-white hover:bg-destructive-solid/90")} onClick={() => ask && onYes(ask)}>
            {button}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function AddPerson({ open, onClose, onMade }: { open: boolean; onClose: () => void; onMade: (m: Made) => void }) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="rounded-2xl sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Add person</DialogTitle>
          <DialogDescription>They sign in with a temporary password, which you get next, and then choose their own.</DialogDescription>
        </DialogHeader>
        <AddForm onMade={onMade} onCancel={onClose} />
      </DialogContent>
    </Dialog>
  );
}

function AddForm({ onMade, onCancel }: { onMade: (m: Made) => void; onCancel: () => void }) {
  const { errors, busy, form } = useForm(async (v) => onMade(await api.addPerson({ name: v.name!, email: v.email! })));
  return (
    <form {...form} className="mt-1 flex flex-col gap-4">
      <TextField label="Name" name="name" autoComplete="off" maxLength={80} error={errors.name} className="h-10" />
      <TextField label="Email" name="email" type="email" inputMode="email" autoComplete="off" autoCapitalize="none" spellCheck={false} error={errors.email} className="h-10" />
      <FormError>{errors[""]}</FormError>
      <DialogFooter className="mt-1">
        <Button type="button" variant="outline" className="rounded-full" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" className="rounded-full" disabled={busy}>
          Add
        </Button>
      </DialogFooter>
    </form>
  );
}

interface Made { person: Person; password: string }

/** Closes only with its button: the password is gone after that. */
function TemporaryPassword({ made, onClose }: { made: Made | null; onClose: () => void }) {
  const m = useLast(made);
  const [copied, copy] = useCopy();
  const Icon = copied === "ok" ? CheckIcon : CopyIcon;
  return (
    <Dialog open={!!made}>
      <DialogContent className="rounded-2xl sm:max-w-md" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>Temporary password</DialogTitle>
          <DialogDescription>
            For <strong className="font-semibold text-foreground">{m?.person.name}</strong> ({m?.person.email}). Pass it on yourself: it isn&apos;t shown again, and it works until they choose their own.
          </DialogDescription>
        </DialogHeader>
        <div className="flex h-12 items-center justify-between gap-3 rounded-xl border bg-card pr-2 pl-4">
          <code className="min-w-0 truncate font-mono text-[15px] select-all max-sm:text-[14px]">{m?.password}</code>
          <Button type="button" variant="ghost" className="h-8 shrink-0 rounded-full px-3" onClick={() => m && copy(m.password)}>
            <Icon aria-hidden />
            {copied === "ok" ? "Copied" : copied === "fail" ? "Couldn't copy" : "Copy"}
          </Button>
        </div>
        <DialogFooter>
          <Button className="rounded-full" onClick={onClose}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
