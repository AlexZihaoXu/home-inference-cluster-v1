// Settings, "People", where people sign in with Google (admins only): the list of who may, who of them has signed in, and the
// accounts of those who are off it.

import { MENU_ITEM } from "@/components/ChatMenu";
import { FormError, TextArea, useForm } from "@/components/fields";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { type AllowedList, api, type Listed, type Person } from "@/lib/api";
import { initialsOf } from "@/lib/initials";
import { dayInText } from "@/lib/time";
import { cn } from "@/lib/utils";
import { useApp } from "@/state";
import { EllipsisIcon, KeySquareIcon, LockOpenIcon, PlusIcon, ShieldIcon, ShieldOffIcon, Trash2Icon, UserRoundPlusIcon, UserRoundXIcon, type LucideIcon } from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Item, List, Sign } from "./List";
import { Head, useLast } from "./parts";
import { type KeysOf, PersonKeys } from "./PersonKeys";
import { Part, PILL } from "./Row";

/** What a confirmation is about. */
type Ask = { what: "off"; entry: Listed } | { what: "admin" | "delete"; person: Person };

/** What someone goes by before they have signed in. */
const nameOf = (l: Listed) => l.person?.name ?? (l.note || l.email);
const lastHere = (p: Person) => (p.lastUsedAt === null ? "not here yet" : `last here ${dayInText(p.lastUsedAt)}`);
const addedLine = (l: Listed) => (l.addedAt === null ? "Named in the server's config" : `Added ${dayInText(l.addedAt)}${l.fromServer ? " on the server" : l.addedBy ? ` by ${l.addedBy}` : ""}`);

export function AllowedPeople() {
  const { user } = useApp();
  const [list, setList] = useState<AllowedList | null>(null);
  const [error, setError] = useState<string>();
  const [ask, setAsk] = useState<Ask | null>(null);
  const [adding, setAdding] = useState(false);
  const [keysOf, setKeysOf] = useState<KeysOf | null>(null);
  const load = useCallback(() => api.allowed().then(setList, (err: Error) => setError(err.message)), []);
  useEffect(() => void load(), [load]);
  const act = async (what: Promise<unknown>) => {
    setError(undefined);
    await what.catch((err: Error) => setError(err.message));
    await load();
  };
  const yes = (a: Ask) => void act(a.what === "off" ? api.disallow(a.entry.id!) : a.what === "admin" ? api.changePerson(a.person.id, { role: "admin" }) : api.removePerson(a.person.id));
  const keys = (p: Person) => ({ Icon: KeySquareIcon, label: "API keys", run: () => void act(api.keysOf(p.id).then((r) => setKeysOf({ person: p, keys: r.keys }))) });

  const itemsFor = (l: Listed): Item[] => {
    const p = l.person;
    if (p?.id === user.id) return [];
    return [
      ...(p ? [keys(p)] : []),
      ...(p && !l.first
        ? [p.role === "admin"
          ? { Icon: ShieldOffIcon, label: "Not an admin any more", run: () => void act(api.changePerson(p.id, { role: "user" })) }
          : { Icon: ShieldIcon, label: "Make admin", run: () => setAsk({ what: "admin", person: p }) }]
        : []),
      ...(p?.disabled ? [{ Icon: LockOpenIcon, label: "Enable", run: () => void act(api.changePerson(p.id, { disabled: false })) }] : []),
      ...(l.first || l.id === null ? [] : [{ Icon: UserRoundXIcon, label: "Remove from the list", red: true, run: () => setAsk({ what: "off", entry: l }) }]),
    ];
  };
  const [here, waiting] = [list?.people.filter((l) => l.person) ?? [], list?.people.filter((l) => !l.person) ?? []];
  return (
    <>
      <Head title="People" action={
        <Button variant="outline" className={PILL} data-setting="Add people" onClick={() => setAdding(true)}>
          <PlusIcon aria-hidden />
          Add people
        </Button>
      }>
        Only they can sign in here, with Google.
      </Head>
      {error && <div className="mb-3"><FormError>{error}</FormError></div>}
      {list && (
        <div className="animate-in duration-150 fade-in-0 motion-reduce:animate-none">
          <List>
            {here.map((l) => (
              <Item key={l.email} sign={<Sign text={initialsOf(nameOf(l))} />} name={nameOf(l)} faded={l.person!.disabled} tag={l.person!.disabled ? "Disabled" : l.person!.role === "admin" ? "Admin" : undefined} about={`${l.email}, ${l.person!.id === user.id ? "you" : lastHere(l.person!)}`} hint={addedLine(l)}>
                <Menu name={nameOf(l)} items={itemsFor(l)} />
              </Item>
            ))}
          </List>
          {waiting.length > 0 && (
            <div className="mt-[var(--set-part-gap)]">
              <Part title="Not signed in yet" description="They get an account the first time they sign in.">
                <List>
                  {waiting.map((l) => (
                    <Item key={l.email} sign={<Sign text={initialsOf(nameOf(l))} />} name={nameOf(l)} tag={l.first ? "Admin" : undefined} about={l.note ? l.email : addedLine(l)} hint={addedLine(l)}>
                      <Menu name={nameOf(l)} items={itemsFor(l)} />
                    </Item>
                  ))}
                </List>
              </Part>
            </div>
          )}
          {list.former.length > 0 && (
            <div className="mt-[var(--set-part-gap)]">
              <Part title="Not on the list" description="They can't sign in. Their chats and files are kept until you delete the account.">
                <List>
                  {list.former.map((p) => (
                    <Item key={p.id} sign={<Sign text={initialsOf(p.name)} />} name={p.name} faded about={`${p.email}, ${lastHere(p)}`}>
                      <Menu
                        name={p.name}
                        items={[
                          { Icon: UserRoundPlusIcon, label: "Put back on the list", run: () => void act(api.allow(p.email)) },
                          { Icon: Trash2Icon, label: "Delete account", red: true, run: () => setAsk({ what: "delete", person: p }) },
                        ]}
                      />
                    </Item>
                  ))}
                </List>
              </Part>
            </div>
          )}
        </div>
      )}
      <AddPeople open={adding} onClose={() => setAdding(false)} onAdded={(l) => (setAdding(false), setError(undefined), setList(l))} />
      <PersonKeys of={keysOf} onChange={setKeysOf} onClose={() => setKeysOf(null)} />
      <Confirm ask={ask} onClose={() => setAsk(null)} onYes={yes} />
    </>
  );
}

interface Item { Icon: LucideIcon; label: string; red?: boolean; run: () => void }

function Menu({ name, items }: { name: string; items: Item[] }) {
  if (!items.length) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={`Options for ${name}`} className="shrink-0 text-muted-foreground data-[state=open]:bg-accent">
          <EllipsisIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-48 rounded-2xl p-1.5">
        {items.map(({ Icon, label, red, run }, i) => (
          <div key={label}>
            {red && i > 0 && <DropdownMenuSeparator />}
            <DropdownMenuItem className={cn(MENU_ITEM, red && "text-destructive focus:text-destructive [&_svg]:!text-destructive")} onSelect={run}>
              <Icon />
              {label}
            </DropdownMenuItem>
          </div>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Confirm({ ask, onClose, onYes }: { ask: Ask | null; onClose: () => void; onYes: (a: Ask) => void }) {
  const a = useLast(ask);
  const strong = (text: string) => <strong className="font-semibold [overflow-wrap:anywhere] text-foreground">{text}</strong>;
  let [title, text, button]: [string, ReactNode, string] = ["", null, ""];
  if (a?.what === "off") {
    title = "Remove from the list?";
    button = "Remove";
    text = a.entry.person
      ? <>{strong(nameOf(a.entry))} is signed out on all devices right away and can&apos;t sign in any more. A reply being written for them stops, and so do their API keys and shared links. Their chats and files stay: once they are back on the list, they have everything again.</>
      : <>{strong(nameOf(a.entry))} can&apos;t sign in any more. They haven&apos;t signed in yet, so there is nothing else to stop.</>;
  } else if (a?.what === "admin") {
    title = button = "Make admin";
    title += "?";
    text = <>{strong(a.person.name)} can then add and remove people, you too, and change everything else in the admin settings.</>;
  } else if (a) {
    title = "Delete account?";
    button = "Delete";
    text = <>This deletes the account of {strong(a.person.name)} with all chats, images and files. It can&apos;t be undone. The tokens they used stay in the totals, without the name.</>;
  }
  return (
    <AlertDialog open={!!ask} onOpenChange={(o) => !o && onClose()}>
      <AlertDialogContent className="rounded-2xl sm:max-w-md">
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{text}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className="rounded-full">Cancel</AlertDialogCancel>
          <AlertDialogAction className={cn("rounded-full", a?.what !== "admin" && "bg-destructive-solid text-white hover:bg-destructive-solid/90")} onClick={() => ask && onYes(ask)}>
            {button}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function AddPeople({ open, onClose, onAdded }: { open: boolean; onClose: () => void; onAdded: (l: AllowedList) => void }) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="rounded-2xl sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Add people</DialogTitle>
          <DialogDescription>The addresses of their Google accounts. They aren&apos;t told: send them the link to this app yourself.</DialogDescription>
        </DialogHeader>
        <AddForm onAdded={onAdded} onCancel={onClose} />
      </DialogContent>
    </Dialog>
  );
}

function AddForm({ onAdded, onCancel }: { onAdded: (l: AllowedList) => void; onCancel: () => void }) {
  const { errors, busy, form } = useForm(async (v) => onAdded(await api.allow(v.people!)));
  return (
    <form {...form} className="mt-1 flex flex-col gap-4">
      <TextArea label="Email addresses" name="people" rows={5} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} placeholder={"maria@example.com | Maria\nsam@example.com"} error={errors.people} hint="One on each line, with a name after | if you like." />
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
