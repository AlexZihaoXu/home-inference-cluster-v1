// Settings, "API keys": one's own keys for other programs, and how to use them. A new key is shown once, right after it was
// made: the server only keeps a hash of it.

import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { ColoredCode } from "@/components/ColoredCode";
import { MENU_ITEM } from "@/components/ChatMenu";
import { useCopy } from "@/components/CopyCode";
import { FormError, TextField, useForm } from "@/components/fields";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent } from "@/components/ui/collapsible";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { api, type ApiKey, type OfferedModel } from "@/lib/api";
import { cn } from "@/lib/utils";
import { CheckIcon, CopyIcon, EllipsisIcon, KeyRoundIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { RadioGroup } from "radix-ui";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import "@/nodes/nodes.css";
import { aboutKey, addsNow, type Example, example, ending, INSTALL_PI, SCRIPTS, setupCommand, type System } from "./key-text";
import "./keys.css";
import { Item, List, Sign } from "./List";
import { Head, Tag, useLast } from "./parts";
import { Part, PILL, Row } from "./Row";

export function KeySettings() {
  const [list, setList] = useState<{ keys: ApiKey[]; max: number; models: OfferedModel[] } | null>(null);
  const [error, setError] = useState<string>();
  /** The window that asks for a name: for a new key, or one that gets another name. */
  const [naming, setNaming] = useState<"new" | ApiKey | null>(null);
  const [made, setMade] = useState<{ key: ApiKey; secret: string } | null>(null);
  const [deleting, setDeleting] = useState<ApiKey | null>(null);
  const load = useCallback(() => api.keys().then(setList, (err: Error) => setError(err.message)), []);
  useEffect(() => void load(), [load]);
  const full = !!list && list.keys.length >= list.max;
  const remove = async (k: ApiKey) => {
    setError(undefined);
    await api.deleteKey(k.id).catch((err: Error) => setError(err.message));
    await load();
  };
  return (
    <>
      <Head title="API keys" action={
        <Button variant="outline" className={PILL} data-setting="Create key" disabled={!list || full} onClick={() => setNaming("new")}>
          <PlusIcon aria-hidden />
          Create key
        </Button>
      }>
        To use the models here from other apps and your own programs.
      </Head>
      {error && <div className="mb-3"><FormError>{error}</FormError></div>}
      {list && (
        <div className="animate-in duration-150 fade-in-0 motion-reduce:animate-none">
          <List empty="You have no keys yet.">
            {list.keys.map((k) => (
              <Item
                key={k.id}
                sign={<Sign Icon={KeyRoundIcon} />}
                name={k.name}
                faded={k.off}
                tag={k.off ? "Switched off" : undefined}
                about={k.off ? `${ending(k)}, switched off by an admin, so it doesn't work now` : aboutKey(k)}
              >
                <KeyMenu name={k.name} onRename={() => setNaming(k)} onDelete={() => setDeleting(k)} />
              </Item>
            ))}
          </List>
          {full && <p className="set-note mt-3">You have {list.max} keys, the most there can be. Delete one you no longer use to make another.</p>}
          <HowTo />
          <SetUpAgent models={list.models} />
        </div>
      )}
      <NameWindow
        asked={naming}
        onClose={() => setNaming(null)}
        onMade={(m) => {
          setNaming(null);
          if (m) setMade(m);
          void load();
        }}
      />
      <NewKey made={made} onClose={() => setMade(null)} />
      <Delete asked={deleting} onClose={() => setDeleting(null)} onYes={(k) => void remove(k)} />
    </>
  );
}

function KeyMenu({ name, onRename, onDelete }: { name: string; onRename: () => void; onDelete: () => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={`Options for ${name}`} className="shrink-0 text-muted-foreground data-[state=open]:bg-accent">
          <EllipsisIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-40 rounded-2xl p-1.5">
        <DropdownMenuItem className={MENU_ITEM} onSelect={onRename}>
          <PencilIcon />
          Rename
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem className={cn(MENU_ITEM, "text-destructive focus:text-destructive [&_svg]:!text-destructive")} onSelect={onDelete}>
          <Trash2Icon />
          Delete
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// ---- windows ----

function NameWindow({ asked, onClose, onMade }: { asked: "new" | ApiKey | null; onClose: () => void; onMade: (m: { key: ApiKey; secret: string } | null) => void }) {
  const it = useLast(asked);
  const old = it === "new" ? null : it;
  return (
    <Dialog open={asked !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="rounded-2xl sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{old ? "Rename key" : "Create key"}</DialogTitle>
          <DialogDescription>{old ? "Your usage shows it under the new name too. The key itself stays the same." : "Name it after what will use it, so you can tell your keys apart."}</DialogDescription>
        </DialogHeader>
        <NameForm old={old} onCancel={onClose} onMade={onMade} />
      </DialogContent>
    </Dialog>
  );
}

function NameForm({ old, onCancel, onMade }: { old: ApiKey | null; onCancel: () => void; onMade: (m: { key: ApiKey; secret: string } | null) => void }) {
  const { errors, busy, form } = useForm(async ({ name = "" }) => {
    if (!old) return onMade(await api.createKey(name));
    if (name.trim() !== old.name) await api.renameKey(old.id, name);
    onMade(null);
  });
  return (
    <form {...form} className="mt-1 flex flex-col gap-4">
      <TextField label="Name" name="name" defaultValue={old?.name} placeholder={old ? undefined : "Laptop scripts"} autoComplete="off" maxLength={60} error={errors.name} className="h-10" onFocus={(e) => e.currentTarget.select()} />
      <FormError>{errors[""]}</FormError>
      <DialogFooter className="mt-1">
        <Button type="button" variant="outline" className="rounded-full" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" className="rounded-full" disabled={busy}>
          {old ? "Rename" : "Create"}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** The new key, this once. Closing it before the key was copied first says what that means. */
function NewKey({ made, onClose }: { made: { key: ApiKey; secret: string } | null; onClose: () => void }) {
  const m = useLast(made);
  const field = useRef<HTMLElement>(null);
  const [copied, copy] = useCopy();
  const [taken, setTaken] = useState(false);
  const [warned, setWarned] = useState(false);
  useEffect(() => {
    if (!made) return;
    setTaken(false);
    setWarned(false);
  }, [made]);
  useEffect(() => {
    if (copied === "ok") setTaken(true);
  }, [copied]);
  const select = () => {
    field.current?.focus({ preventScroll: true });
    if (field.current) getSelection()?.selectAllChildren(field.current);
  };
  const leave = () => (taken || warned ? onClose() : setWarned(true));
  /** Escape or a press beside it: easily done by accident. */
  const slip = (e: Event) => {
    if (taken) return;
    e.preventDefault();
    setWarned(true);
  };
  const Icon = copied === "ok" ? CheckIcon : CopyIcon;
  return (
    <Dialog open={!!made} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="rounded-2xl sm:max-w-md"
        showCloseButton={false}
        onEscapeKeyDown={slip}
        onPointerDownOutside={slip}
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          select();
        }}
      >
        <DialogHeader>
          <DialogTitle>Your new key</DialogTitle>
          <DialogDescription>
            Copy <strong className="font-semibold [overflow-wrap:anywhere] text-foreground">{m?.key.name}</strong> now and keep it somewhere safe. It&apos;s shown only this once: nobody can look it up later.
          </DialogDescription>
        </DialogHeader>
        <div>
          <code ref={field} tabIndex={0} role="textbox" aria-readonly aria-label="The new key" className="key-new" onCopy={() => setTaken(true)} onClick={select}>{m?.secret}</code>
          <Collapsible open={warned && !taken}>
            <CollapsibleContent className="fold">
              <div className="pt-3">
                <p role="alert" className="key-warn">You haven&apos;t copied it yet. Once this window is closed the key is gone, and you&apos;d have to make a new one.</p>
              </div>
            </CollapsibleContent>
          </Collapsible>
          <p className="set-note mt-3 max-sm:text-center">For pi or opencode, the command under &ldquo;Set up a coding agent&rdquo; on this page puts it in the right place.</p>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" className="rounded-full" onClick={leave}>
            {warned && !taken ? "Close anyway" : "Done"}
          </Button>
          <Button type="button" className="min-w-[96px] rounded-full" onClick={() => m && copy(m.secret)}>
            <Icon aria-hidden />
            <span aria-live="polite">{copied === "ok" ? "Copied" : copied === "fail" ? "Couldn't copy" : "Copy"}</span>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Delete({ asked, onClose, onYes }: { asked: ApiKey | null; onClose: () => void; onYes: (k: ApiKey) => void }) {
  const k = useLast(asked);
  return (
    <AlertDialog open={!!asked} onOpenChange={(o) => !o && onClose()}>
      <AlertDialogContent className="rounded-2xl sm:max-w-md">
        <AlertDialogHeader>
          <AlertDialogTitle>Delete key?</AlertDialogTitle>
          <AlertDialogDescription>
            Whatever uses <strong className="font-semibold [overflow-wrap:anywhere] text-foreground">{k?.name}</strong> stops working right away. This can&apos;t be undone. What it has used stays in your usage.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className="rounded-full">Cancel</AlertDialogCancel>
          <AlertDialogAction className="rounded-full bg-destructive-solid text-white hover:bg-destructive-solid/90" onClick={() => asked && onYes(asked)}>
            Delete
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

// ---- how to use them ----

const KINDS: Array<[Example, string]> = [["curl", "curl"], ["python", "Python"]];

function HowTo() {
  const id = useId();
  const [kind, setKind] = useState<Example>("curl");
  const [address, model] = [`${location.origin}/v1`, "default"];
  const text = example(kind, address, model);
  return (
    <div className="mt-[var(--set-part-gap)]">
      <Part title="How to use them" description="Apps that work with OpenAI's API also work here: give them this address, a key and the model. “default” is always the one the chats use.">
        <Row id={`${id}-address`} title="Address" description={<span className="key-address text-foreground">{address}</span>}>
          <CopyButton text={address} what="the address" />
        </Row>
        <Row id={`${id}-model`} title="Model name" description={<span className="key-address text-foreground">{model}</span>}>
          <CopyButton text={model} what="the model name" />
        </Row>
        <div data-setting="Example" className="border-t pt-[14px]">
          <CodeBox label="Example" kinds={KINDS} kind={kind} onKind={setKind} text={text} language={kind === "curl" ? "bash" : "python"} what="the example" />
          <p className="set-note mt-3">
            Put your key in place of YOUR_KEY.{kind === "python" && <> This needs the <code className="font-mono">openai</code> package.</>} When others are waiting too, an answer can take longer to begin.
          </p>
        </div>
      </Part>
    </div>
  );
}

const LINK = "rounded-sm text-link underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50";
const SYSTEMS: Array<[System, string]> = [["unix", "macOS and Linux"], ["windows", "Windows"]];

function SetUpAgent({ models }: { models: OfferedModel[] }) {
  const [on, setOn] = useState<System>(() => (/^Win/.test(navigator.platform) ? "windows" : "unix"));
  const where = on === "unix" ? "a terminal" : "PowerShell", language = on === "unix" ? "bash" : "powershell";
  return (
    <>
      <div className="mt-[var(--set-part-gap)]">
        <Part title="Install pi" description="A coding agent that works in your terminal. Skip this if you have it already, or use opencode.">
          <div data-setting="Install pi">
            <CodeBox label="Command that installs pi" kinds={SYSTEMS} kind={on} onKind={setOn} text={INSTALL_PI[on]} language={language} what="the command that installs pi" />
            <p className="set-note mt-3">
              Run it in {where}. It also gets {on === "unix" ? "Node.js if that's" : "Node.js and Git if they're"} missing. Then set it up below. More on{" "}
              <a href="https://pi.dev" target="_blank" rel="noreferrer" className={LINK}>pi.dev</a>.
            </p>
          </div>
        </Part>
      </div>
      <div className="mt-[var(--set-part-gap)]">
        <Part title="Set up a coding agent" description="Adds the models here to pi or opencode on your computer, and to pi the command /remote-control, to follow it from the Code page. It asks first, and keeps your other settings.">
          <div data-setting="Set up a coding agent">
            <CodeBox label="Command" kinds={SYSTEMS} kind={on} onKind={setOn} text={setupCommand(on, location.origin)} language={language} what="the command" />
            <p className="set-note mt-3">
              {addsNow(models)} Run it in {where}, and again to update it or to take it out. You can{" "}
              <a href={SCRIPTS[on]} target="_blank" rel="noreferrer" className={LINK}>read the script</a> first.
            </p>
          </div>
        </Part>
      </div>
    </>
  );
}

/** Code to copy, in one of a few kinds. */
function CodeBox<K extends string>({ label, kinds, kind, onKind, text, language, what }: { label: string; kinds: Array<[K, string]>; kind: K; onKind: (k: K) => void; text: string; language: string; what: string }) {
  return (
    <div className="key-example">
      <header>
        <RadioGroup.Root value={kind} onValueChange={(v) => onKind(v as K)} orientation="horizontal" aria-label={`${label} for`} className="node-tabs">
          {kinds.map(([k, name]) => <RadioGroup.Item key={k} value={k}>{name}</RadioGroup.Item>)}
        </RadioGroup.Root>
        <CopyButton text={text} what={what} quiet />
      </header>
      <pre tabIndex={0} aria-label={label} className="thin-scroll"><ColoredCode text={text} language={language} /></pre>
    </div>
  );
}

function CopyButton({ text, what, quiet }: { text: string; what: string; quiet?: boolean }) {
  const [copied, copy] = useCopy();
  const Icon = copied === "ok" ? CheckIcon : CopyIcon;
  return (
    <Button type="button" variant={quiet ? "ghost" : "outline"} className={cn(PILL, "has-[>svg]:px-3", quiet && "text-muted-foreground")} aria-label={copied === "idle" ? `Copy ${what}` : undefined} onClick={() => copy(text)}>
      <Icon aria-hidden />
      <span aria-live="polite">{copied === "ok" ? "Copied" : copied === "fail" ? "Couldn't copy" : "Copy"}</span>
    </Button>
  );
}
