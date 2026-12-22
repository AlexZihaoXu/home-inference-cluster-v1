// How this server reaches a node: its name here, its address, the keys, and whether the web tools may use it.

import { FormError, PasswordField, TextField } from "@/components/fields";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { api, ApiError, type ComputeNode, type KeyKind } from "@/lib/api";
import { PILL, Row } from "@/settings/Row";
import { Switch } from "radix-ui";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { nameOf } from "./text";

const KEYS: Array<{ kind: KeyKind; title: string; text: string }> = [
  { kind: "inference", title: "Inference key", text: "To send it replies to write" },
  { kind: "admin", title: "Admin key", text: "To start, stop and configure it from here" },
  { kind: "web", title: "Web key", text: "To search the web and open pages through its connection" },
];

type Change = Parameters<typeof api.changeNode>[1];
/** `ask`: a form to open from elsewhere on the page. */
export type Open = "address" | KeyKind | null;

export function Connection({ node: n, onChange, open, setOpen }: { node: ComputeNode; onChange: (c: Change) => Promise<void>; open: Open; setOpen: (o: Open) => void }) {
  const id = useId();
  const [error, setError] = useState<string | null>(null);
  const toggle = (o: Open) => setOpen(open === o ? null : o);
  const done = () => setOpen(null);
  return (
    <>
      <NameRow node={n} onChange={onChange} />
      <Folding
        id={`${id}-address`}
        title="Address"
        description={<span className="font-mono text-[12px] break-all">{n.address}</span>}
        open={open === "address"}
        onToggle={() => toggle("address")}
        button="Change"
      >
        <AddressForm node={n} onChange={onChange} onDone={done} />
      </Folding>
      {KEYS.map(({ kind, title, text }) => (
        <Folding
          key={kind}
          id={`${id}-${kind}`}
          title={title}
          description={n.lost.includes(kind) ? <span className="text-destructive">Can&apos;t be read any more: this server&apos;s key file has changed. Enter it again.</span> : `${text}${n.keys[kind] ? "" : ". Not set"}`}
          open={open === kind}
          onToggle={() => toggle(kind)}
          button={n.keys[kind] || n.lost.includes(kind) ? "Replace" : "Add"}
        >
          <KeyForm kind={kind} title={title} set={n.keys[kind]} onChange={onChange} onDone={done} />
        </Folding>
      ))}
      <Row
        id={`${id}-use`}
        title="Web access"
        description={error ? <span className="text-destructive" role="alert">{error}</span> : n.web.offered === false ? "This node doesn't offer it: it's switched off in its config" : "Searches and pages go through this node's connection, in turn with the others that have it on"}
      >
        <Switch.Root
          checked={n.web.on}
          disabled={!n.web.on && n.web.offered === false}
          onCheckedChange={(on) => {
            setError(null);
            onChange({ web: on }).catch((err: Error) => setError(err.message));
          }}
          aria-labelledby={`${id}-use`}
          className="wg-switch disabled:cursor-default disabled:opacity-50"
        >
          <Switch.Thumb className="wg-switch-thumb" />
        </Switch.Root>
      </Row>
    </>
  );
}

function Folding({ id, title, description, open, onToggle, button, children }: { id: string; title: string; description: ReactNode; open: boolean; onToggle: () => void; button: string; children: ReactNode }) {
  return (
    <Collapsible open={open}>
      <Row id={id} title={title} description={description}>
        <Button variant="outline" className={PILL} aria-expanded={open} aria-describedby={id} onClick={onToggle}>
          {open ? "Cancel" : button}
        </Button>
      </Row>
      <CollapsibleContent className="fold -mx-1">{children}</CollapsibleContent>
    </Collapsible>
  );
}

function NameRow({ node: n, onChange }: { node: ComputeNode; onChange: (c: Change) => Promise<void> }) {
  const id = useId();
  const [value, setValue] = useState(n.name);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setValue(n.name), [n.name]);
  const save = () => {
    if (value.trim() === n.name) return setValue(n.name);
    onChange({ name: value }).catch((err: Error) => setError(err.message));
  };
  return (
    <Row id={`${id}-name`} title="Name" description={error ? <span className="text-destructive" role="alert">{error}</span> : "What it's called here. Empty: the name it gives itself"}>
      <Input
        value={value}
        placeholder={n.ownName}
        maxLength={60}
        autoComplete="off"
        aria-labelledby={`${id}-name`}
        aria-invalid={!!error}
        onChange={(e) => {
          setValue(e.target.value);
          setError(null);
        }}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") setValue(n.name);
        }}
        className="h-9 w-[220px] shrink-0 rounded-xl px-3 text-[16px] shadow-none max-sm:w-[150px] md:text-sm"
      />
    </Row>
  );
}

/** Sends a form's fields; what is wrong shows at the field it's about. */
function useSend(send: (v: Record<string, string>) => Promise<void>, fallback: string) {
  const form = useRef<HTMLFormElement>(null);
  const [error, setError] = useState<{ field: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  return {
    error: (field: string) => (error?.field === field ? error.text : undefined), busy,
    form: {
      ref: form, noValidate: true as const, onInput: () => setError(null),
      onSubmit: async (e: FormEvent) => {
        e.preventDefault();
        if (busy || !form.current) return;
        setBusy(true);
        try {
          await send(Object.fromEntries([...new FormData(form.current)].map(([k, v]) => [k, String(v)])));
        } catch (err) {
          const field = (err instanceof ApiError && err.field) || "";
          const el = form.current?.elements.namedItem(field || fallback);
          if (el instanceof HTMLInputElement) el.focus();
          setError({ field: el ? field : "", text: (err as Error).message });
        } finally {
          setBusy(false);
        }
      },
    },
  };
}

const FORM = "flex max-w-[380px] flex-col gap-4 px-1 pt-1 pb-5 max-sm:max-w-none";

function KeyForm({ kind, title, set, onChange, onDone }: { kind: KeyKind; title: string; set: boolean; onChange: (c: Change) => Promise<void>; onDone: () => void }) {
  const s = useSend(async (v) => {
    if (!v[kind]?.trim()) throw new ApiError(400, "Enter the key.", kind);
    await onChange({ keys: { [kind]: v[kind] } });
    onDone();
  }, kind);
  return (
    <form {...s.form} className={FORM}>
      <PasswordField label={`New ${title.toLowerCase()}`} name={kind} autoComplete="off" autoFocus error={s.error(kind) ?? s.error("address")} hint={kind === "admin" && !set ? "On the node, the command inference-node keygen -role admin prints one, with the line for its config" : "It's tried before it's saved"} className="h-10" />
      <FormError>{s.error("")}</FormError>
      <div className="flex gap-2">
        <Button type="submit" className="h-9 rounded-full px-4" disabled={s.busy}>
          Save key
        </Button>
        {set && kind !== "inference" && (
          <Button type="button" variant="ghost" className="h-9 rounded-full px-3.5 text-muted-foreground" onClick={() => void onChange({ keys: { [kind]: null } }).then(onDone, () => {})}>
            Take it away
          </Button>
        )}
      </div>
    </form>
  );
}

function AddressForm({ node: n, onChange, onDone }: { node: ComputeNode; onChange: (c: Change) => Promise<void>; onDone: () => void }) {
  const s = useSend(async (v) => {
    const keys = Object.fromEntries(KEYS.filter(({ kind }) => v[kind]?.trim()).map(({ kind }) => [kind, v[kind]!]));
    await onChange({ address: v.address!, ...(Object.keys(keys).length ? { keys } : {}) });
    onDone();
  }, "address");
  const wanted = KEYS.filter(({ kind }) => n.keys[kind] || kind === "inference");
  return (
    <form {...s.form} className={FORM}>
      <TextField label="New address" name="address" defaultValue={n.address} autoFocus autoComplete="off" autoCapitalize="none" spellCheck={false} inputMode="url" error={s.error("address")} hint={`Keys are only sent to the address they were entered for, so enter ${wanted.length === 1 ? "it" : "them"} again.`} className="h-10" />
      {wanted.map(({ kind, title }) => <PasswordField key={kind} label={title} name={kind} autoComplete="off" error={s.error(kind)} className="h-10" />)}
      <FormError>{s.error("")}</FormError>
      <Button type="submit" className="h-9 self-start rounded-full px-4" disabled={s.busy} aria-label={`Change the address of ${nameOf(n)}`}>
        Change address
      </Button>
    </form>
  );
}
