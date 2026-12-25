// Settings, "Server": what a kWh costs, from which day and at which time, and the machine's values that no node measures.
// Everything here is saved together.

import { FormError } from "@/components/fields";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { api, ApiError, type ElectricitySettings } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Choice } from "@/nodes/EngineOptions";
import "@/nodes/nodes.css";
import { dayOf as dayOfDate, noon, timeZone } from "@/usage/period";
import { ChevronDownIcon, PlusIcon, XIcon } from "lucide-react";
import { RadioGroup, Switch } from "radix-ui";
import { createContext, useContext, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { DayPrice } from "./DayPrice";
import { addPiece, addSheet, centsText, dayOf, draftOf, type Extra, fieldOf, flat, MACHINE, type PieceDraft, planOf, type PlanDraft, type PriceDraft, setApart, type SheetDraft, sheetOn, sorted, type Step } from "./electricity-plan";
import { Part, PILL, Row } from "./Row";
import "@/usage/usage.css";

/** How often the power now is asked for. */
const NOW_MS = 5000;
const today = () => dayOfDate(new Date());
const dayText = (day: string) => (day ? noon(day).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "no day");
/** Without the keys, which say nothing. */
const same = (a: PlanDraft, b: PlanDraft) => JSON.stringify(a, (k, v: unknown) => (k === "key" ? undefined : v)) === JSON.stringify(b, (k, v: unknown) => (k === "key" ? undefined : v));

export function ElectricityPart() {
  const [all, setAll] = useState<ElectricitySettings | null>(null);
  const [error, setError] = useState<string>();
  useEffect(() => {
    void api.electricityPlan().then(setAll, (err: Error) => setError(err.message));
    const t = window.setInterval(() => {
      if (!document.hidden) void api.electricityPlan().then(({ now }) => setAll((old) => old && { ...old, now }), () => {});
    }, NOW_MS);
    return () => window.clearInterval(t);
  }, []);
  return (
    <div className="mt-[var(--set-part-gap)]" data-setting="Electricity">
      <Part title="Electricity" description="For the usage pages. Everyone sees their own kWh there, only admins the cost.">
        {all ? <Editor all={all} onSaved={setAll} /> : <FormError>{error}</FormError>}
      </Part>
    </div>
  );
}

/** What is wrong, by the field it's about ("" is about everything). */
type Wrong = { field: string; text: string } | null;
const WrongContext = createContext<{ wrong: Wrong; id: string }>({ wrong: null, id: "" });

function Editor({ all, onSaved }: { all: ElectricitySettings; onSaved: (all: ElectricitySettings) => void }) {
  const id = useId();
  const [draft, setDraft] = useState(() => draftOf(all.plan));
  const [saved, setSaved] = useState(draft);
  const [wrong, setWrong] = useState<Wrong>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(() => currentOf(draft.price));
  const [weekend, setWeekend] = useState(false);
  const [machine, setMachine] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  // Once it's there: it can be in the other days, or in the fold.
  useEffect(() => void (wrong?.field && form.current?.querySelector<HTMLElement>(`[data-field="${wrong.field}"]`)?.focus()), [wrong]);
  const changed = !same(draft, saved);
  const { price } = draft;

  const change = (d: PlanDraft) => {
    setDraft(d);
    setWrong(null);
  };
  const setPrice = (p: PriceDraft | null) => change({ ...draft, price: p });
  const undo = () => {
    change(saved);
    if (!saved.price?.sheets.some((s) => s.key === open)) setOpen(currentOf(saved.price));
  };
  /** Shows an error at its field, wherever that is. */
  const say = (field: string, text: string, d: PlanDraft) => {
    setWrong({ field, text });
    const [, i, list] = /^price\.sheets\.(\d+)\.(\w+)/.exec(field) ?? [];
    if (i) setOpen(d.price!.sheets[Number(i)]!.key);
    if (list === "weekday" || list === "weekend") setWeekend(list === "weekend");
    if (field.startsWith("machine.")) setMachine(true);
  };
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!changed || busy) return;
    const d = sorted(draft);
    setDraft(d);
    const read = planOf(d);
    if ("error" in read) return say(read.field, read.error, d);
    setBusy(true);
    try {
      onSaved(await api.setElectricityPlan(read.plan));
      setSaved(d);
      setWrong(null);
    } catch (err) {
      say(err instanceof ApiError ? fieldOf(err.field, d) : "", (err as Error).message, d);
    } finally {
      setBusy(false);
    }
  };

  const at = price?.sheets.findIndex((s) => s.key === open) ?? -1;
  const sheet = price?.sheets[at];
  const now = all.now;
  return (
    <WrongContext value={{ wrong, id: `${id}-wrong` }}>
      <form ref={form} noValidate onSubmit={(e) => void save(e)}>
        <Row id={`${id}-power`} title="Power now" description="What the nodes draw from the wall">
          <Value>{now.watts === null ? "Not known" : `${Math.round(now.watts).toLocaleString("en-US")} W`}</Value>
        </Row>
        {!price && (
          <Row id={`${id}-none`} title="Price of a kWh" description="None set, so the usage pages show kWh only">
            <Button type="button" variant="outline" className={PILL} onClick={() => {
              const p = flat(timeZone(), today());
              setPrice(p);
              setOpen(p.sheets[0]!.key);
              setWeekend(false);
              window.setTimeout(() => form.current?.querySelector<HTMLElement>('[data-field="price.sheets.0.weekday.0.price"]')?.focus(), 0);
            }}>
              Set a price
            </Button>
          </Row>
        )}
        {price && sheet && (
          <>
            <Row id={`${id}-now`} title="Price of a kWh" description="Now, with everything in it">
              <Value>{now.cents === null ? "None yet" : centsText(now.cents)}</Value>
            </Row>
            <Row id={`${id}-sheets`} title="Prices" description={price.sheets.length > 1 ? "Each goes on until the next begins" : "Add new ones when they change: the old ones stay for the days before"} below>
              <div className="flex shrink-0 items-center gap-2">
                {price.sheets.length > 1 && (
                  <Choice
                    value={open}
                    values={[...price.sheets].sort((a, b) => (a.from < b.from ? 1 : -1)).map((s) => s.key)}
                    label={(k) => `From ${dayText(price.sheets.find((s) => s.key === k)!.from)}${k === currentOf(price) ? " (now)" : ""}`}
                    onChange={(k) => {
                      setOpen(k);
                      setWrong(null);
                    }}
                    about={{ "aria-labelledby": `${id}-sheets` }}
                    className="w-[210px] max-sm:w-auto max-sm:min-w-0 max-sm:flex-1"
                  />
                )}
                <Button type="button" variant="outline" className={PILL} onClick={() => {
                  const { price: p, added } = addSheet(price, today());
                  setPrice(p);
                  setOpen(added.key);
                }}>
                  <PlusIcon aria-hidden />
                  New prices
                </Button>
              </div>
            </Row>
            <Sheet
              key={sheet.key}
              sheet={sheet}
              path={`price.sheets.${at}`}
              weekend={weekend && sheet.apart}
              onWeekend={setWeekend}
              onChange={(s) => setPrice({ ...price, sheets: price.sheets.with(at, s) })}
              onRemove={() => {
                const sheets = price.sheets.toSpliced(at, 1);
                setPrice(sheets.length ? { ...price, sheets } : null);
                setOpen(currentOf({ ...price, sheets }));
              }}
            />
            {(price.holidays.length > 0 || price.sheets.some((s) => s.apart)) && <Holidays days={price.holidays} onChange={(holidays) => setPrice({ ...price, holidays })} />}
            <Row id={`${id}-tz`} title="Time zone" description={<>Whose clock the times are on<At field="price.tz" /></>} below>
              <Field field="price.tz" value={price.tz} onChange={(tz) => setPrice({ ...price, tz })} labelledBy={`${id}-tz`} list={`${id}-zones`} className="w-[210px] max-sm:w-full" />
              <datalist id={`${id}-zones`}>{zones().map((z) => <option key={z} value={z} />)}</datalist>
            </Row>
            <Row id={`${id}-currency`} title="Currency" description={<>{currencyName(price.currency) ?? "Three letters, such as USD"}<At field="price.currency" /></>} below>
              <Field field="price.currency" value={price.currency} onChange={(c) => setPrice({ ...price, currency: c.toUpperCase() })} labelledBy={`${id}-currency`} className="w-[210px] max-sm:w-full" />
            </Row>
          </>
        )}
        <Machine values={draft.machine} open={machine} onOpen={setMachine} onChange={(m) => change({ ...draft, machine: m })} />
        <div className="mt-2 empty:hidden"><At field="" /></div>
        <div className="node-save" data-open={changed} inert={!changed} role="region" aria-label="Unsaved changes">
          <div>
            <span className="truncate">Not saved yet</span>
            <div className="flex shrink-0 gap-2">
              <Button type="button" variant="ghost" className="h-8 rounded-full px-3 text-muted-foreground" onClick={undo}>Undo</Button>
              <Button type="submit" className="h-8 rounded-full px-3.5" disabled={busy}>Save</Button>
            </div>
          </div>
        </div>
      </form>
    </WrongContext>
  );
}

/** The sheet that counts today, else the first one. */
function currentOf(p: PriceDraft | null): number {
  if (!p?.sheets.length) return 0;
  const list = [...p.sheets].sort((a, b) => (a.from < b.from ? -1 : 1));
  return list[Math.max(0, sheetOn(list, today()))]!.key;
}

const Value = ({ children }: { children: ReactNode }) => <span className="shrink-0 text-sm font-medium tabular-nums">{children}</span>;

/** The error of a field, if it has one, on a line of its own. */
function At({ field }: { field: string }) {
  const { wrong, id } = useContext(WrongContext);
  return wrong?.field === field ? <span id={id} role="alert" className="block text-[13px] leading-[18px] text-destructive">{wrong.text}</span> : null;
}

function Field({ field, value, onChange, unit, type, label, labelledBy, list, className, disabled }: {
  field: string; value: string; onChange: (v: string) => void; unit?: string; type?: "time" | "date"; label?: string; labelledBy?: string; list?: string; className?: string; disabled?: boolean;
}) {
  const { wrong, id } = useContext(WrongContext);
  const isWrong = wrong?.field === field;
  return (
    <label className={cn("set-field", className)} data-wrong={isWrong}>
      <input
        value={value}
        type={type ?? "text"}
        step={type === "time" ? 900 : undefined}
        list={list}
        inputMode={unit ? "decimal" : undefined}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        disabled={disabled}
        data-field={field}
        aria-label={label}
        aria-labelledby={labelledBy}
        aria-invalid={isWrong}
        aria-describedby={isWrong ? id : undefined}
        onChange={(e) => onChange(e.target.value)}
      />
      {unit && <span>{unit}</span>}
    </label>
  );
}

const EXTRA_FIELDS: ReadonlyArray<{ id: Extra; name: string; unit: string }> = [
  { id: "added", name: "Added", unit: "¢" },
  { id: "losses", name: "Losses", unit: "%" },
  { id: "tax", name: "Tax", unit: "%" },
  { id: "rebate", name: "Rebate", unit: "%" },
];

function Sheet({ sheet: s, path, weekend, onWeekend, onChange, onRemove }: { sheet: SheetDraft; path: string; weekend: boolean; onWeekend: (on: boolean) => void; onChange: (s: SheetDraft) => void; onRemove: () => void }) {
  const id = useId();
  const { wrong } = useContext(WrongContext);
  const which = weekend ? "weekend" : "weekday";
  // While a number is half typed the chart stays as it was.
  const day = dayOf(s, weekend);
  const last = useRef<Step[] | null>(null);
  if (day) last.current = day;
  return (
    <div className="set-card set-sheet">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-3">
            <span id={`${id}-from`} className="text-sm leading-5 font-medium">First day</span>
            <Field field={`${path}.from`} type="date" value={s.from} onChange={(from) => onChange({ ...s, from })} labelledBy={`${id}-from`} className="w-[150px]" />
          </div>
          <At field={`${path}.from`} />
        </div>
        <Button type="button" variant="ghost" className="-mr-3 h-[36px] rounded-full px-3 text-muted-foreground" onClick={onRemove}>Remove</Button>
      </div>
      <div className="set-sheet-days">
        {s.apart ? (
          <RadioGroup.Root value={which} onValueChange={(v) => onWeekend(v === "weekend")} orientation="horizontal" aria-label="Days" className="node-tabs">
            <RadioGroup.Item value="weekday">Weekdays</RadioGroup.Item>
            <RadioGroup.Item value="weekend">Weekends</RadioGroup.Item>
          </RadioGroup.Root>
        ) : (
          <span className="text-sm leading-8 font-medium">Every day</span>
        )}
        <label className="flex min-h-8 items-center justify-between gap-2.5 text-[13px] text-muted-foreground">
          <span id={`${id}-apart`}>Other prices on weekends</span>
          <Switch.Root checked={s.apart} onCheckedChange={(on) => (onChange(setApart(s, on)), onWeekend(on))} aria-labelledby={`${id}-apart`} className="wg-switch">
            <Switch.Thumb className="wg-switch-thumb" />
          </Switch.Root>
        </label>
      </div>
      <div className="set-sheet-day">
        <Pieces list={s[which]} path={`${path}.${which}`} onChange={(l) => onChange({ ...s, [which]: l })} />
        <figure className="min-w-0">
          {last.current && <DayPrice steps={last.current} />}
          <figcaption className="mt-1 text-center text-[13px] leading-[18px] text-muted-foreground">{last.current ? "A kWh with everything in it" : ""}</figcaption>
        </figure>
      </div>
      <div className="set-sheet-extras">
        {EXTRA_FIELDS.map((x) => (
          <div key={x.id} className="min-w-0">
            <span id={`${id}-${x.id}`} className="mb-1 block truncate text-[13px] leading-[18px] text-muted-foreground">{x.name}</span>
            <Field field={`${path}.${x.id}`} value={s[x.id]} onChange={(v) => onChange({ ...s, [x.id]: v })} unit={x.unit} labelledBy={`${id}-${x.id}`} />
          </div>
        ))}
      </div>
      {EXTRA_FIELDS.some((x) => wrong?.field === `${path}.${x.id}`) ? <div className="mt-2"><At field={wrong!.field} /></div> : <p className="set-note mt-2">What is added counts for every kWh. Losses come on top of both, then tax, less the rebate.</p>}
    </div>
  );
}

function Pieces({ list, path, onChange }: { list: PieceDraft[]; path: string; onChange: (l: PieceDraft[]) => void }) {
  return (
    <div>
      <ul className="set-pieces" aria-label="Prices by time of day">
        {list.map((p, i) => (
          <li key={p.key}>
            <Field field={`${path}.${i}.from`} type="time" value={p.from} disabled={i === 0} label={`Price ${i + 1} from`} onChange={(from) => onChange(list.with(i, { ...p, from }))} />
            <Field field={`${path}.${i}.price`} value={p.price} unit="¢" label={`Price ${i + 1}`} onChange={(price) => onChange(list.with(i, { ...p, price }))} />
            {i > 0 && (
              <Button type="button" variant="ghost" size="icon" className="size-8 rounded-full text-muted-foreground" aria-label={`Remove price ${i + 1}`} title="Remove" onClick={() => onChange(list.toSpliced(i, 1))}>
                <XIcon aria-hidden />
              </Button>
            )}
            <At field={`${path}.${i}.from`} />
            <At field={`${path}.${i}.price`} />
          </li>
        ))}
      </ul>
      <Button type="button" variant="ghost" className="mt-1.5 -ml-3 h-8 rounded-full px-3 text-muted-foreground" onClick={() => onChange(addPiece(list))}>
        <PlusIcon aria-hidden />
        Another time
      </Button>
    </div>
  );
}

function Holidays({ days, onChange }: { days: string[]; onChange: (days: string[]) => void }) {
  const id = useId();
  const [day, setDay] = useState("");
  const add = () => {
    if (!day) return;
    onChange([...new Set([...days, day])].sort());
    setDay("");
  };
  return (
    <div className="border-t [&>[data-setting]]:border-t-0">
      <Row id={`${id}-days`} title="Holidays" description={<>Days with the prices of a weekend<At field="price.holidays" /></>} below>
        <div className="flex shrink-0 items-center gap-2">
          <label className="set-field w-[150px] max-sm:w-auto max-sm:min-w-0 max-sm:flex-1">
            <input type="date" value={day} data-field="price.holidays" aria-labelledby={`${id}-days`} onChange={(e) => setDay(e.target.value)} onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), add())} />
          </label>
          <Button type="button" variant="outline" className={PILL} disabled={!day} onClick={add}>Add</Button>
        </div>
      </Row>
      {days.length > 0 && (
        <ul className="set-holidays" aria-labelledby={`${id}-days`}>
          {days.map((d) => (
            <li key={d}>
              {dayText(d)}
              <button type="button" aria-label={`Remove ${dayText(d)}`} title="Remove" onClick={() => onChange(days.filter((x) => x !== d))}><XIcon aria-hidden /></button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const MACHINE_TEXT: Record<(typeof MACHINE)[number], { name: string; unit: string; about: string }> = {
  idleW: { name: "Idle, without the cards", unit: "W", about: "What everything but the graphics cards draws with nothing to do. The cards say theirs." },
  workingW: { name: "Working, without the cards", unit: "W", about: "The same while replies are being written." },
  efficiency: { name: "Power supply", unit: "%", about: "How much of what it takes from the wall it passes on. The rest is heat." },
};

/** What no node measures: an estimate, which counts from when it's changed. */
function Machine({ values, open, onOpen, onChange }: { values: PlanDraft["machine"]; open: boolean; onOpen: (open: boolean) => void; onChange: (m: PlanDraft["machine"]) => void }) {
  const id = useId();
  return (
    <Collapsible open={open} onOpenChange={onOpen} className="border-t" data-setting="The machine">
      <CollapsibleTrigger className="group/machine flex w-full items-center justify-between gap-4 rounded-lg py-[14px] text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
        <span className="min-w-0">
          <span className="block text-sm leading-5 font-medium">The machine</span>
          <span className="mt-0.5 block text-[13px] leading-[18px] text-muted-foreground">What no node measures, as an estimate. Changes count from now on, not for the past.</span>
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

let known: string[] | undefined;
const zones = () => (known ??= Intl.supportedValuesOf?.("timeZone") ?? []);
/** "US Dollar"; null: not a currency. */
function currencyName(code: string): string | null {
  try {
    const name = new Intl.DisplayNames("en-US", { type: "currency" }).of(code);
    return name && name !== code ? name : null;
  } catch {
    return null;
  }
}
