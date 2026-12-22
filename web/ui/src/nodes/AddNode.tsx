// The dialog to add a node: its address and keys, a check that says what is there, and then adding it.

import { FormError, PasswordField, TextField } from "@/components/fields";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, ApiError, type FoundNode, type KeyKind } from "@/lib/api";
import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { Switch } from "radix-ui";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { count } from "./text";

export function AddNode({ open, onClose, onAdded }: { open: boolean; onClose: () => void; onAdded: (id: string) => void }) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="no-scrollbar max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-2xl sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Add node</DialogTitle>
          <DialogDescription>The keys are the ones its keygen command printed. They are stored encrypted and never shown again.</DialogDescription>
        </DialogHeader>
        <Form onCancel={onClose} onAdded={onAdded} />
      </DialogContent>
    </Dialog>
  );
}

const MORE: readonly string[] = ["admin", "web"];

function Form({ onCancel, onAdded }: { onCancel: () => void; onAdded: (id: string) => void }) {
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  /** What is typed, also in the fields that are folded away. */
  const typed = useRef<Record<string, string>>({});
  const [error, setError] = useState<{ field: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [more, setMore] = useState(false);
  const [found, setFound] = useState<FoundNode | null>(null);
  /** Goes on showing what was found while that folds away. */
  const last = useRef<FoundNode | null>(null);
  if (found) last.current = found;
  const [web, setWeb] = useState(true);
  const f = found ?? last.current;
  useEffect(() => {
    if (!error?.field) return;
    const el = form.current?.elements.namedItem(error.field);
    if (el instanceof HTMLInputElement) el.focus();
  }, [error]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const v = typed.current;
    const keys = Object.fromEntries((["inference", "admin", "web"] as KeyKind[]).filter((k) => v[k]?.trim()).map((k) => [k, v[k]!]));
    setBusy(true);
    setError(null);
    try {
      if (!found) setFound((await api.checkNode({ address: v.address ?? "", keys })).found);
      else onAdded((await api.addNode({ name: v.name ?? "", address: v.address ?? "", keys, web: found.web.allowed && web })).id);
    } catch (err) {
      const field = err instanceof ApiError ? (err.field ?? "") : "";
      if (MORE.includes(field)) setMore(true);
      setFound(null);
      setError({ field, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };
  const on = (field: string) => (error?.field === field ? error.text : undefined);
  return (
    <form
      ref={form}
      noValidate
      className="mt-1 flex flex-col"
      onSubmit={(e) => void submit(e)}
      // Another address or key: what was found doesn't count any more. The name isn't part of that.
      onInput={(e) => {
        const { name, value } = e.target as HTMLInputElement;
        typed.current[name] = value;
        if (name === "name") return;
        setFound(null);
        setError(null);
      }}
    >
      <div className="flex flex-col gap-4">
        <TextField label="Address" name="address" autoFocus autoComplete="off" autoCapitalize="none" spellCheck={false} inputMode="url" placeholder="http://192.0.2.10:8090" error={on("address")} className="h-10" />
        <PasswordField label="Inference key" name="inference" autoComplete="off" error={on("inference")} hint="Lets this server send it replies to write" className="h-10" />
      </div>
      <Collapsible open={more} onOpenChange={setMore} className="mt-2">
        <CollapsibleTrigger className="group/more -ml-1 flex h-9 items-center gap-1.5 rounded-lg px-1 text-[14px] text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50">
          More: name, admin key, web key
          <ChevronDownIcon className="fold-chevron size-4 group-data-[state=open]/more:rotate-180" aria-hidden />
        </CollapsibleTrigger>
        {/* Wider by the focus rings, which would be cut off while it slides. */}
        <CollapsibleContent className="fold -mx-1">
          <div className="flex flex-col gap-4 px-1 pt-2 pb-1">
            <TextField label="Name" name="name" defaultValue={typed.current.name} autoComplete="off" maxLength={60} placeholder="The node's own" error={on("name")} className="h-10" />
            <PasswordField label="Admin key" name="admin" defaultValue={typed.current.admin} autoComplete="off" error={on("admin")} hint="To start, stop and configure it from here" className="h-10" />
            <PasswordField label="Web key" name="web" defaultValue={typed.current.web} autoComplete="off" error={on("web")} hint="To search the web and open pages through its connection" className="h-10" />
          </div>
        </CollapsibleContent>
      </Collapsible>
      <div role="status">
        <Collapsible open={found !== null}>
          <CollapsibleContent className="fold">
            {f && (
              <div className="pt-3">
                <div className="node-found">
                  <div className="flex items-center gap-2 font-medium">
                    <CheckIcon className="size-4 shrink-0 text-[var(--wg-good)]" aria-hidden />
                    <span className="min-w-0 truncate">Found {f.name || "a node"}</span>
                  </div>
                  <ul>
                    {f.models.map((m) => (
                      <li key={m.id}>
                        <span className="break-all text-foreground">{m.id}</span>, {count(m.maxContext)} tokens of context{m.slots ? `, ${m.slots} at the same time` : ""}
                      </li>
                    ))}
                    {f.models.length === 0 && <li>{f.engine ? "No model" : "No engine: it can only be used for web access"}</li>}
                    {f.engine?.name && <li>Engine {f.engine.name} {f.engine.version}</li>}
                    <li>{f.keys.admin ? "Can be configured from here" : "Can't be configured from here without an admin key"}</li>
                    {f.web.offered && !f.web.allowed && <li>Offers web access, but not with {f.keys.web ? "these keys" : "this key"}</li>}
                  </ul>
                  {f.web.allowed && (
                    <div className="mt-3 flex items-center justify-between gap-4 border-t pt-3">
                      <span id={`${id}-web`}>Use it for web access too</span>
                      <Switch.Root checked={web} onCheckedChange={setWeb} aria-labelledby={`${id}-web`} className="wg-switch">
                        <Switch.Thumb className="wg-switch-thumb" />
                      </Switch.Root>
                    </div>
                  )}
                </div>
              </div>
            )}
          </CollapsibleContent>
        </Collapsible>
      </div>
      {error && !error.field && <div className="mt-3"><FormError>{error.text}</FormError></div>}
      <DialogFooter className="mt-5">
        <Button type="button" variant="outline" className="rounded-full" onClick={onCancel}>
          Cancel
        </Button>
        {/* As wide with either word. */}
        <Button type="submit" className="min-w-[100px] rounded-full" aria-busy={busy} disabled={busy}>
          {found ? "Add node" : busy ? "Checking" : "Check"}
        </Button>
      </DialogFooter>
    </form>
  );
}
