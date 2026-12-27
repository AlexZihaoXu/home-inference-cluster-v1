// Settings, "Server": what a kWh costs in each place where there are nodes, from which day and at which time. Everything here
// is saved together. Where a node is, and what no node measures, is on the node's own page (nodes/Electricity.tsx).

import { FormError } from "@/components/fields";
import { Button } from "@/components/ui/button";
import { api, ApiError, type ElectricitySettings } from "@/lib/api";
import { Choice } from "@/nodes/EngineOptions";
import "@/nodes/nodes.css";
import { timeZone } from "@/lib/time-zone";
import { dayOf as dayOfDate, noon } from "@/usage/period";
import { PlusIcon, XIcon } from "lucide-react";
import { RadioGroup, Switch } from "radix-ui";
import { useContext, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { DayPrice } from "./DayPrice";
import { addPiece, addSheet, centsText, dayOf, draftOf, type Extra, fieldOf, flat, newPlace, type PieceDraft, type PlaceDraft, planOf, type PlanDraft, type PriceDraft, setApart, type SheetDraft, sheetOn, sorted, type Step } from "./electricity-plan";
import { At, Field, SaveBar, Value, type Wrong, WrongContext } from "./Field";
import { Part, PILL, Row } from "./Row";
import { TimeZonePicker } from "./TimeZonePicker";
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

function Editor({ all, onSaved }: { all: ElectricitySettings; onSaved: (all: ElectricitySettings) => void }) {
  const id = useId();
  const [draft, setDraft] = useState(() => draftOf(all.plan));
  const [saved, setSaved] = useState(draft);
  const [wrong, setWrong] = useState<Wrong>(null);
  const [busy, setBusy] = useState(false);
  const [at, setAt] = useState(draft.places[0]!.id);
  const [open, setOpen] = useState(() => currentOf(draft.places[0]!.price));
  const [weekend, setWeekend] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const focus = (field: string) => form.current?.querySelector<HTMLElement>(`[data-field="${field}"]`)?.focus();
  // Once it's there: it can be in another place, or in the other days.
  useEffect(() => void (wrong?.field && focus(wrong.field)), [wrong]);
  const changed = !same(draft, saved);
  const n = Math.max(0, draft.places.findIndex((p) => p.id === at));
  const place = draft.places[n]!;
  const { price } = place;
  const path = `places.${n}`;

  const change = (d: PlanDraft) => {
    setDraft(d);
    setWrong(null);
  };
  const setPlace = (p: PlaceDraft) => change({ ...draft, places: draft.places.with(n, p) });
  const setPrice = (p: PriceDraft | null) => setPlace({ ...place, price: p });
  const goTo = (p: PlaceDraft) => {
    setAt(p.id);
    setOpen(currentOf(p.price));
    setWeekend(false);
    setWrong(null);
  };
  const undo = () => {
    change(saved);
    const p = saved.places.find((x) => x.id === at) ?? saved.places[0]!;
    if (p.id !== at || !p.price?.sheets.some((s) => s.key === open)) goTo(p);
  };
  /** Shows an error at its field, wherever that is. */
  const say = (field: string, text: string, d: PlanDraft) => {
    const [, i, sheet, list] = /^places\.(\d+)\.(?:price\.sheets\.(\d+)\.(\w+))?/.exec(field) ?? [];
    const p = i && d.places[Number(i)];
    if (p && p.id !== at) goTo(p);
    if (p && sheet) setOpen(p.price!.sheets[Number(sheet)]!.key);
    if (list === "weekday" || list === "weekend") setWeekend(list === "weekend");
    setWrong({ field, text });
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

  const nth = price?.sheets.findIndex((s) => s.key === open) ?? -1;
  const sheet = price?.sheets[nth];
  const now = all.now;
  const cents = now.cents[place.id] ?? null;
  const several = draft.places.length > 1;
  const here = all.nodes[place.id] ?? [];
  return (
    <WrongContext value={{ wrong, id: `${id}-wrong` }}>
      <form ref={form} noValidate onSubmit={(e) => void save(e)}>
        <Row id={`${id}-power`} title="Power now" description="What the nodes draw from the wall">
          <Value>{now.watts === null ? "Not known" : `${Math.round(now.watts).toLocaleString("en-US")} W`}</Value>
        </Row>
        <Row id={`${id}-places`} title="Places" description={<>Nodes in the same place have the same prices<At field="places" /></>} below={several}>
          <div className="flex shrink-0 items-center gap-2">
            {several && (
              <Choice
                value={place.id}
                values={draft.places.map((p) => p.id)}
                label={(x) => draft.places.find((p) => p.id === x)!.name.trim() || "New place"}
                onChange={(x) => goTo(draft.places.find((p) => p.id === x)!)}
                about={{ "aria-labelledby": `${id}-places` }}
                className="w-[210px] max-sm:w-auto max-sm:min-w-0 max-sm:flex-1"
              />
            )}
            <Button type="button" variant="outline" className={PILL} data-field="places" onClick={() => {
              const p = newPlace();
              change({ ...draft, places: [...draft.places, p] });
              goTo(p);
              window.setTimeout(() => focus(`places.${draft.places.length}.name`), 0);
            }}>
              <PlusIcon aria-hidden />
              New place
            </Button>
          </div>
        </Row>
        {several && (
          <Row id={`${id}-name`} title="Place name" description={<>{here.length ? `Here: ${here.join(", ")}` : "No node is here yet. You choose it on a node's page"}<At field={`${path}.name`} /></>} below>
            <div className="flex shrink-0 items-center gap-2">
              <Field field={`${path}.name`} value={place.name} onChange={(name) => setPlace({ ...place, name })} labelledBy={`${id}-name`} className="w-[210px] max-sm:w-auto max-sm:min-w-0 max-sm:flex-1" />
              <Button type="button" variant="ghost" className={`${PILL} text-muted-foreground`} onClick={() => {
                const places = draft.places.toSpliced(n, 1);
                change({ ...draft, places });
                goTo(places[Math.max(0, n - 1)]!);
              }}>
                Remove
              </Button>
            </div>
          </Row>
        )}
        {!price && (
          <Row id={`${id}-none`} title="Price of a kWh" description={several ? "None set, so what is used here has no cost" : "None set, so the usage pages show kWh only"}>
            <Button type="button" variant="outline" className={PILL} onClick={() => {
              const p = flat(timeZone(), today());
              setPrice(p);
              setOpen(p.sheets[0]!.key);
              setWeekend(false);
              window.setTimeout(() => focus(`${path}.price.sheets.0.weekday.0.price`), 0);
            }}>
              Set a price
            </Button>
          </Row>
        )}
        {price && sheet && (
          <>
            <Row id={`${id}-now`} title="Price of a kWh" description="Now, with everything in it">
              <Value>{cents === null ? "None yet" : centsText(cents)}</Value>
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
              path={`${path}.price.sheets.${nth}`}
              weekend={weekend && sheet.apart}
              onWeekend={setWeekend}
              onChange={(s) => setPrice({ ...price, sheets: price.sheets.with(nth, s) })}
              onRemove={() => {
                const sheets = price.sheets.toSpliced(nth, 1);
                setPrice(sheets.length ? { ...price, sheets } : null);
                setOpen(currentOf({ ...price, sheets }));
              }}
            />
            {(price.holidays.length > 0 || price.sheets.some((s) => s.apart)) && <Holidays field={`${path}.price.holidays`} days={price.holidays} onChange={(holidays) => setPrice({ ...price, holidays })} />}
            <Row id={`${id}-tz`} title="Time zone" description={<>Whose clock the times are on<At field={`${path}.price.tz`} /></>} below>
              <TimeZonePicker value={price.tz} onChange={(tz) => tz && setPrice({ ...price, tz })} labelledBy={`${id}-tz`} field={`${path}.price.tz`} wrong={wrong?.field === `${path}.price.tz`} className="w-[210px] max-sm:w-full" />
            </Row>
          </>
        )}
        {draft.places.some((p) => p.price) && (
          <Row id={`${id}-currency`} title="Currency" description={<>{currencyName(draft.currency) ?? "Three letters, such as USD"}{several && ", for all places"}<At field="currency" /></>} below>
            <Field field="currency" value={draft.currency} onChange={(c) => change({ ...draft, currency: c.toUpperCase() })} labelledBy={`${id}-currency`} className="w-[210px] max-sm:w-full" />
          </Row>
        )}
        <div className="mt-2 empty:hidden"><At field="" /></div>
        <SaveBar open={changed} busy={busy} onUndo={undo} />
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
        <label className="flex min-h-8 items-center justify-between gap-2.5 text-13 text-muted-foreground">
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
          <figcaption className="mt-1 text-center text-13 leading-l18 text-muted-foreground">{last.current ? "A kWh with everything in it" : ""}</figcaption>
        </figure>
      </div>
      <div className="set-sheet-extras">
        {EXTRA_FIELDS.map((x) => (
          <div key={x.id} className="min-w-0">
            <span id={`${id}-${x.id}`} className="mb-1 block truncate text-13 leading-l18 text-muted-foreground">{x.name}</span>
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

function Holidays({ field, days, onChange }: { field: string; days: string[]; onChange: (days: string[]) => void }) {
  const id = useId();
  const [day, setDay] = useState("");
  const add = () => {
    if (!day) return;
    onChange([...new Set([...days, day])].sort());
    setDay("");
  };
  return (
    <div className="border-t [&>[data-setting]]:border-t-0">
      <Row id={`${id}-days`} title="Holidays" description={<>Days with the prices of a weekend<At field={field} /></>} below>
        <div className="flex shrink-0 items-center gap-2">
          <label className="set-field w-[150px] max-sm:w-auto max-sm:min-w-0 max-sm:flex-1">
            <input type="date" value={day} data-field={field} aria-labelledby={`${id}-days`} onChange={(e) => setDay(e.target.value)} onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), add())} />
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

/** "US Dollar"; null: not a currency. */
function currencyName(code: string): string | null {
  try {
    const name = new Intl.DisplayNames("en-US", { type: "currency" }).of(code);
    return name && name !== code ? name : null;
  } catch {
    return null;
  }
}
