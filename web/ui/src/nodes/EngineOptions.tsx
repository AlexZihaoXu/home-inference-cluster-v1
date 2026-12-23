// The engine's settings, drawn from the schema the node sends: what each is in plain words, its own name beside it, and what
// the engine runs with where that is something else. The node checks them; saved ones count from its next start.

import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ApiError, type ComputeNode, type EngineOption, type EngineSettings, type EngineValues, type SettingValue } from "@/lib/api";
import { cn } from "@/lib/utils";
import { CheckIcon, ChevronDownIcon, PlusIcon, XIcon } from "lucide-react";
import { DropdownMenu as Menu, Switch } from "radix-ui";
import { useId, useMemo, useRef, useState } from "react";
import { FormError } from "@/components/fields";
import { Note } from "./shared";
import { count, GROUPS, type GroupId, memoryFor, numberIn, said, shown, SLOTS, sizesShown, slotSizes, withSizes, wrongWith } from "./text";

/** Numbers stay as they are typed until they're saved. */
type Draft = Record<string, SettingValue>;
const textOf = (v: SettingValue | undefined, o: EngineOption): SettingValue => (v === undefined ? (o.type === "boolean" ? false : "") : typeof v === "number" && !o.enum ? String(v) : v);
const valueOf = (d: SettingValue, o: EngineOption): SettingValue | null => ((o.type === "integer" || o.type === "number") && typeof d === "string" ? numberIn(d) : d);

export function EngineOptions({ settings: s, machine, onSave, onRestart }: {
  settings: EngineSettings;
  /** Of the node while its engine runs, to say what other sizes of the slots would do to its memory. */
  machine: ComputeNode["machine"];
  onSave: (v: EngineValues) => Promise<void>;
  /** They're saved: now the restart, which asks first. */
  onRestart: () => void;
}) {
  const saved = s.pending ?? s.active;
  const [draft, setDraft] = useState<Draft>({});
  /** The sizes of the slots as they are typed; null: as saved. Only where the node can have different ones. */
  const [sizes, setSizes] = useState<string[] | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [more, setMore] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const names = Object.keys(s.schema);
  const same = (name: string) => !Object.hasOwn(draft, name) || valueOf(draft[name]!, s.schema[name]!) === saved[name];
  const sized = Object.hasOwn(s.schema, "slot_ctx");
  const resized = sizes !== null && String(sizes.map(numberIn)) !== String(slotSizes(saved));
  const changed = names.filter((n) => !same(n));
  const n = changed.length + (resized ? 1 : 0);
  /** Goes on showing the number while the bar fades out. */
  const last = useRef(n);
  if (n > 0) last.current = n;
  const groups = useMemo(() => {
    const by = new Map<GroupId, string[]>(GROUPS.map((g) => [g.id, []]));
    // In the order of the words here, then the ones only the node knows.
    for (const name of names) if (!sized || name === "slot_ctx" || !SLOTS.includes(name)) by.get(said(name, s.schema[name]!).group)!.push(name);
    // The sizes of the slots come first, wherever the node has them.
    return GROUPS.map((g) => ({ ...g, names: by.get(g.id)!.sort((a, b) => Number(b === "slot_ctx") - Number(a === "slot_ctx")) })).filter((g) => g.names.length > 0);
  }, [s.schema]);

  const undo = () => {
    setDraft({});
    setSizes(null);
    setErrors({});
  };
  const save = async (restart: boolean) => {
    if (busy) return;
    let values: EngineValues = { ...saved };
    const wrong: Record<string, string> = {};
    if (resized) {
      const typed = sizes.map(numberIn);
      typed.forEach((v, i) => {
        const w = wrongWith(v, s.schema.ctx!);
        if (w) wrong[`slot_ctx ${i}`] = w;
      });
      if (!Object.keys(wrong).length) values = withSizes(values, typed as number[]);
    }
    for (const name of changed) {
      const v = valueOf(draft[name]!, s.schema[name]!);
      const w = wrongWith(v, s.schema[name]!);
      if (w) wrong[name] = w;
      else values[name] = v!;
    }
    const show = (errs: Record<string, string>) => {
      setErrors(errs);
      const slot = Object.keys(errs).find((x) => x.startsWith("slot_ctx "));
      if (slot) return void window.setTimeout(() => form.current?.querySelector<HTMLElement>(`[data-slot-row="${slot.split(" ")[1]}"] input`)?.focus(), 50);
      const first = names.find((x) => errs[x]);
      if (!first) return;
      if (said(first, s.schema[first]!).group === "advanced") setMore(true);
      // After it has unfolded.
      window.setTimeout(() => form.current?.querySelector<HTMLElement>(`[data-option="${CSS.escape(first)}"] :is(input, button)`)?.focus(), 50);
    };
    if (Object.keys(wrong).length) return show(wrong);
    setBusy(true);
    try {
      await onSave(values);
      undo();
      if (restart) onRestart();
    } catch (err) {
      const e = err as ApiError;
      show(e.fields && Object.keys(e.fields).length ? { ...e.fields, ...(names.some((x) => e.fields![x]) ? {} : { "": e.message }) } : { "": e.message });
    } finally {
      setBusy(false);
    }
  };

  const option = (name: string) => name === "slot_ctx" ? (
    <Sizes
      key={name}
      settings={s}
      saved={slotSizes(saved)}
      typed={sizes ?? slotSizes(saved).map(count)}
      changed={resized}
      memory={memoryFor(sizes ? sizes.map((x) => numberIn(x) ?? 0) : slotSizes(saved), slotSizes(s.active), (draft.kv ?? saved.kv) === s.active.kv ? s.memory : null, machine)}
      errors={errors}
      onChange={(v) => {
        setSizes(v);
        setErrors((e) => Object.fromEntries(Object.entries(e).filter(([k]) => k && !SLOTS.includes(k.split(" ")[0]!))));
      }}
    />
  ) : (
    <Option
      key={name}
      name={name}
      option={s.schema[name]!}
      value={Object.hasOwn(draft, name) ? draft[name]! : textOf(saved[name], s.schema[name]!)}
      active={s.active[name]}
      saved={saved[name]}
      changed={!same(name)}
      error={errors[name]}
      onChange={(v) => {
        setDraft((d) => ({ ...d, [name]: v }));
        setErrors(({ [name]: _, "": __, ...rest }) => rest);
      }}
    />
  );
  return (
    <form
      ref={form}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (n > 0) void save(false);
      }}
    >
      {groups.filter((g) => g.id !== "advanced").map((g) => (
        <section key={g.id} className="node-group">
          <h3>{g.title}</h3>
          {g.names.map(option)}
        </section>
      ))}
      {groups.filter((g) => g.id === "advanced").map((g) => (
        <Collapsible key={g.id} open={more} onOpenChange={setMore} className="border-t">
          <CollapsibleTrigger className="group/more flex h-12 w-full items-center gap-1.5 rounded-lg text-left text-[13px] font-semibold text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50">
            {g.title}
            <ChevronDownIcon className="fold-chevron size-4 group-data-[state=open]/more:rotate-180" aria-hidden />
          </CollapsibleTrigger>
          {/* Wider by the marks of changed values and the focus rings. */}
          <CollapsibleContent className="fold -mx-4 px-4">{g.names.map(option)}</CollapsibleContent>
        </Collapsible>
      ))}
      {errors[""] && <div className="mt-3"><Note tone="bad"><FormError>{errors[""]}</FormError></Note></div>}
      <div className="node-save" data-open={n > 0} inert={n === 0} role="region" aria-label="Unsaved changes">
        <div>
          <span className="truncate">{last.current === 1 ? "1 change" : `${last.current} changes`}</span>
          <div className="flex shrink-0 gap-2">
            <Button type="button" variant="ghost" className="h-8 rounded-full px-3 text-muted-foreground max-[359px]:hidden" onClick={undo}>Undo</Button>
            <Button type="submit" variant="outline" className="h-8 rounded-full px-3.5" disabled={busy}>Save</Button>
            <Button type="button" className="h-8 rounded-full px-3.5" disabled={busy} onClick={() => void save(true)}>Save and restart</Button>
          </div>
        </div>
      </div>
    </form>
  );
}

function Option({ name, option: o, value, active, saved, changed, error, onChange }: {
  name: string; option: EngineOption; value: SettingValue; active: SettingValue | undefined; saved: SettingValue | undefined; changed: boolean; error?: string; onChange: (v: SettingValue) => void;
}) {
  const id = useId();
  const words = said(name, o);
  const isSwitch = o.type === "boolean";
  const number = (o.type === "integer" || o.type === "number") && !o.enum;
  // What the engine runs with, wherever the field says something else.
  const note = error ?? (changed || saved !== active ? `Runs with ${shown(active, words)} now`
    : isSwitch ? null
    : number && o.minimum !== undefined && o.maximum !== undefined ? `${shown(o.minimum)} to ${shown(o.maximum)}`
    : o.default === undefined ? "" : value === o.default ? "The default" : `Default: ${shown(o.default, words)}`);
  const about = { "aria-labelledby": `${id}-title`, "aria-describedby": `${id}-text${note ? ` ${id}-note` : ""}` };
  return (
    <div className="node-option" data-option={name} data-changed={changed || saved !== active} data-switch={isSwitch}>
      <div className="min-w-0">
        <h4>
          <span id={`${id}-title`}>{words.title}</span>
          {words.title !== name && <code>{name}</code>}
        </h4>
        <p id={`${id}-text`} className="mt-0.5 text-[13px] leading-[18px] text-pretty text-muted-foreground">{words.text}</p>
      </div>
      <div className="node-control">
        {isSwitch ? (
          <Switch.Root checked={value === true} onCheckedChange={onChange} {...about} className="wg-switch">
            <Switch.Thumb className="wg-switch-thumb" />
          </Switch.Root>
        ) : o.enum ? (
          <Choice value={value} values={o.enum} label={(v) => words.choices?.[String(v)] ?? shown(v, words)} onChange={onChange} wrong={!!error} about={about} />
        ) : (
          <label className="set-field w-full" data-wrong={!!error}>
            <input
              value={String(value)}
              inputMode={o.type === "integer" ? "numeric" : o.type === "number" ? "decimal" : undefined}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              aria-invalid={!!error}
              {...about}
              onChange={(e) => onChange(e.target.value)}
              onKeyDown={(e) => e.key === "Escape" && changed && onChange(textOf(saved, o))}
            />
            {words.unit && <span className="text-[14px]">{words.unit}</span>}
          </label>
        )}
        {/* All but switches always have this line, so that nothing moves when it says something else. */}
        {note !== null && <p id={`${id}-note`} role={error ? "alert" : undefined} data-wrong={!!error} className={error ? undefined : "max-w-full truncate"} title={error ? undefined : note}>{note || "\u00a0"}</p>}
      </div>
    </div>
  );
}

/** The sizes of the slots: one row for each, and what they come to. */
function Sizes({ settings: s, saved, typed, changed, memory, errors, onChange }: {
  settings: EngineSettings; saved: number[]; typed: string[]; changed: boolean; memory: ReturnType<typeof memoryFor>; errors: Record<string, string>; onChange: (v: string[]) => void;
}) {
  const id = useId();
  const list = useRef<HTMLUListElement>(null);
  const words = said("slot_ctx", s.schema.slot_ctx!);
  const active = slotSizes(s.active);
  const other = changed || String(saved) !== String(active);
  const numbers = typed.map(numberIn);
  const known = numbers.every((n) => n !== null);
  const most = s.schema.slots?.maximum ?? 8;
  const error = SLOTS.map((k) => errors[k]).find(Boolean);
  const focus = (i: number) => window.setTimeout(() => list.current?.querySelectorAll<HTMLInputElement>("input")[i]?.focus(), 0);
  return (
    <div className="node-option node-sizes" data-option="slot_ctx" data-changed={other}>
      <h4>
        <span id={`${id}-title`}>{words.title}</span>
        <code>slot_ctx</code>
      </h4>
      <p className="node-sizes-text">{words.text}</p>
      <ul ref={list} aria-labelledby={`${id}-title`}>
        {typed.map((v, i) => {
          const wrong = errors[`slot_ctx ${i}`];
          return (
            <li key={i} data-slot-row={i}>
              <label htmlFor={`${id}-${i}`}>Slot {i + 1}</label>
              <span className="set-field" data-wrong={!!wrong}>
                <input
                  id={`${id}-${i}`}
                  value={v}
                  inputMode="numeric"
                  autoComplete="off"
                  spellCheck={false}
                  aria-invalid={!!wrong}
                  aria-describedby={wrong ? `${id}-${i}-wrong` : undefined}
                  onChange={(e) => onChange(typed.with(i, e.target.value))}
                  onBlur={() => numbers[i] !== null && count(numbers[i]!) !== v && onChange(typed.with(i, count(numbers[i]!)))}
                />
                <span className="text-[14px]">tokens</span>
              </span>
              <Button type="button" variant="ghost" size="icon" className="size-9 rounded-full text-muted-foreground" aria-label={`Remove slot ${i + 1}`} title="Remove" disabled={typed.length === 1} onClick={() => {
                onChange(typed.toSpliced(i, 1));
                focus(Math.min(i, typed.length - 2));
              }}>
                <XIcon aria-hidden />
              </Button>
              {wrong && <p id={`${id}-${i}-wrong`} role="alert">{wrong}</p>}
            </li>
          );
        })}
      </ul>
      <Button type="button" variant="outline" className="h-8 rounded-full px-3.5" disabled={typed.length >= most} onClick={() => {
        // Like the smallest there is: a safe start.
        onChange([...typed, count(Math.min(...numbers.filter((n) => n !== null && n > 0) as number[], ...(known ? [] : [saved[0] ?? 4096])))]);
        focus(typed.length);
      }}>
        <PlusIcon aria-hidden />
        Add slot
      </Button>
      <dl>
        <div><dt>Replies at the same time</dt><dd>{typed.length}</dd></div>
        <div><dt>Longest conversation</dt><dd>{known ? `${count(Math.max(...(numbers as number[])))} tokens` : "–"}</dd></div>
        <div><dt>In total</dt><dd>{known ? `${count((numbers as number[]).reduce((a, b) => a + b, 0))} tokens` : "–"}</dd></div>
      </dl>
      <div className="node-sizes-text" aria-live="polite">
        {error && <p data-wrong="true" role="alert">{error}</p>}
        {other && <p>Runs with {sizesShown(active)} now.</p>}
        {memory && !memory.close && <p>{memory.text}</p>}
        <p>More tokens in total take more memory and make writing a little slower. Conversations kept on disk stay usable with other sizes, in every slot they fit in.</p>
      </div>
      {memory?.close && <Note tone="bad"><p>{memory.text}</p></Note>}
    </div>
  );
}

export function Choice<T extends string | number>({ value, values, label, onChange, wrong, about, className }: {
  value: unknown; values: T[]; label: (v: T) => string; onChange: (v: T) => void; wrong?: boolean; about: { "aria-labelledby": string; "aria-describedby"?: string }; className?: string;
}) {
  const id = useId();
  const now = values.find((v) => v === value);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className={cn("set-field node-select", className ?? "w-full")} data-wrong={wrong} {...about} aria-labelledby={`${about["aria-labelledby"]} ${id}`}>
          <b id={id} className="min-w-0 truncate font-normal">{now === undefined ? String(value) : label(now)}</b>
          <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-(--radix-dropdown-menu-trigger-width) rounded-2xl p-1.5">
        <Menu.RadioGroup value={String(value)} onValueChange={(v) => onChange(values.find((x) => String(x) === v)!)}>
          {values.map((v) => (
            <Menu.RadioItem key={v} value={String(v)} className="flex h-9 cursor-pointer items-center gap-4 rounded-lg px-2.5 text-[14px] outline-none select-none focus:bg-accent">
              <span className="flex-1 truncate">{label(v)}</span>
              <Menu.ItemIndicator><CheckIcon className="size-4" /></Menu.ItemIndicator>
            </Menu.RadioItem>
          ))}
        </Menu.RadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
