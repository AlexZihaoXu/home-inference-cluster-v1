// A node's page: where it is, for the price of its electricity, and what its machine draws that nobody measures.

import { FormError } from "@/components/fields";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { api, ApiError, type NodeElectricity } from "@/lib/api";
import { MACHINE, machineDraft, type MachineDraft, machineOf } from "@/settings/electricity-plan";
import { At, Field, SaveBar, Value, type Wrong, WrongContext } from "@/settings/Field";
import { Part, Row } from "@/settings/Row";
import { ChevronDownIcon } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Choice } from "./EngineOptions";

/** How often the power now is asked for. */
const NOW_MS = 5000;

export function Electricity({ node }: { node: string }) {
  const [all, setAll] = useState<NodeElectricity | null>(null);
  const [error, setError] = useState<string>();
  useEffect(() => {
    void api.nodeElectricity(node).then(setAll, (err: Error) => setError(err.message));
    const t = window.setInterval(() => {
      if (!document.hidden) void api.nodeElectricity(node).then(({ watts }) => setAll((old) => old && { ...old, watts }), () => {});
    }, NOW_MS);
    return () => window.clearInterval(t);
  }, [node]);
  return (
    <Part title="Electricity" description="For the usage pages.">
      <div className="mt-3">{all ? <Editor node={node} all={all} onSaved={setAll} /> : <FormError>{error}</FormError>}</div>
    </Part>
  );
}

function Editor({ node, all, onSaved }: { node: string; all: NodeElectricity; onSaved: (all: NodeElectricity) => void }) {
  const id = useId();
  const [place, setPlace] = useState(all.place);
  const [machine, setMachine] = useState(() => machineDraft(all.machine));
  const [wrong, setWrong] = useState<Wrong>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  // Once it's there: it can be in the fold.
  useEffect(() => void (wrong?.field && form.current?.querySelector<HTMLElement>(`[data-field="${wrong.field}"]`)?.focus()), [wrong]);
  const was = machineDraft(all.machine);
  const changed = place !== all.place || MACHINE.some((k) => machine[k] !== was[k]);
  const say = (field: string, text: string) => {
    if (field.startsWith("machine.")) setOpen(true);
    setWrong({ field, text });
  };
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!changed || busy) return;
    const read = machineOf(machine);
    if ("error" in read) return say(read.field, read.error);
    setBusy(true);
    try {
      const now = await api.setNodeElectricity(node, { machine: read.machine, place });
      onSaved(now);
      setMachine(machineDraft(now.machine));
      setWrong(null);
    } catch (err) {
      const field = err instanceof ApiError ? err.field : undefined;
      say(field?.startsWith("machine.") || field === "place" ? field : "", (err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <WrongContext value={{ wrong, id: `${id}-wrong` }}>
      <form ref={form} noValidate onSubmit={(e) => void save(e)}>
        <Row id={`${id}-power`} title="Power now" description="What it draws from the wall">
          <Value>{all.watts === null ? "Not known" : `${Math.round(all.watts).toLocaleString("en-US")} W`}</Value>
        </Row>
        {all.places.length > 1 && (
          <Row id={`${id}-place`} title="Place" description={<>Whose prices it has. Another one counts from today on<At field="place" /></>} below>
            <Choice
              value={place}
              values={all.places.map((p) => p.id)}
              label={(x) => all.places.find((p) => p.id === x)!.name}
              onChange={(x) => (setPlace(x), setWrong(null))}
              about={{ "aria-labelledby": `${id}-place` }}
              className="w-[210px] max-sm:w-full"
            />
          </Row>
        )}
        <Machine values={machine} open={open} onOpen={setOpen} onChange={(m) => (setMachine(m), setWrong(null))} />
        <div className="mt-2 empty:hidden"><At field="" /></div>
        {changed && <SaveBar open busy={busy} onUndo={() => (setPlace(all.place), setMachine(was), setWrong(null))} />}
      </form>
    </WrongContext>
  );
}

const MACHINE_TEXT: Record<(typeof MACHINE)[number], { name: string; unit: string; about: string }> = {
  idleW: { name: "Idle, everything else", unit: "W", about: "What all but the graphics cards and the processor draws with nothing to do. Those two say theirs. If the processor doesn't, as on Intel, add it here." },
  workingW: { name: "Working, everything else", unit: "W", about: "The same while replies are being written." },
  efficiency: { name: "Power supply", unit: "%", about: "How much of what it takes from the wall it passes on. The rest is heat." },
};

/** What no node measures: an estimate, which counts from when it's changed. */
function Machine({ values, open, onOpen, onChange }: { values: MachineDraft; open: boolean; onOpen: (open: boolean) => void; onChange: (m: MachineDraft) => void }) {
  const id = useId();
  return (
    <Collapsible open={open} onOpenChange={onOpen} className="border-t">
      <CollapsibleTrigger className="group/machine flex w-full items-center justify-between gap-4 rounded-lg py-[14px] text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
        <span className="min-w-0">
          <span className="block text-sm leading-5 font-medium">The machine</span>
          <span className="mt-0.5 block text-13 leading-l18 text-muted-foreground">What no node measures, as an estimate. Changes count from now on, not for the past.</span>
        </span>
        <ChevronDownIcon className="fold-chevron size-4 shrink-0 text-muted-foreground group-data-[state=open]/machine:rotate-180" aria-hidden />
      </CollapsibleTrigger>
      <CollapsibleContent className="fold -mx-1 px-1">
        {MACHINE.map((k) => {
          const t = MACHINE_TEXT[k];
          return (
            <Row key={k} id={`${id}-${k}`} title={t.name} description={<>{t.about}<At field={`machine.${k}`} /></>} sub>
              <Field field={`machine.${k}`} value={values[k]} unit={t.unit} onChange={(v) => onChange({ ...values, [k]: v })} labelledBy={`${id}-${k}`} className="w-[96px] shrink-0" />
            </Row>
          );
        })}
      </CollapsibleContent>
    </Collapsible>
  );
}
