// The widgets' inputs (INF-5). Each keeps its value in the message's WidgetState under its name.

import { DayPicker } from "@/components/DayPicker";
import { cn } from "@/lib/utils";
import { CheckIcon, ChevronDownIcon, MinusIcon, PlusIcon } from "lucide-react";
import { RadioGroup, Select, Slider, Switch } from "radix-ui";
import { useEffect, useId, useState, type ReactNode } from "react";
import { looseNumber } from "./catalog";
import type { Run, Value } from "./expr";
import { useAppear, useHost } from "./host";
import { inputValue, isNumberInput, limits, withUnit, type Item, type Props } from "./resolve";

type ElItem = Extract<Item, { k: "el" }>;

interface Common {
  p: Props;
  id: string;
  value: Value;
  set: (v: string | number | boolean) => void;
  labelId: string;
}

export function InputView({ it, id, run, large }: { it: ElItem; id: string; run: Run; large: boolean }) {
  const { state } = useHost();
  const appear = useAppear();
  const labelId = useId();
  const { value } = inputValue(it.el, it.scope, id, run);
  const c: Common = { p: it.p, id, value, set: (v) => state.set(id, v), labelId };
  // Hundreds of steps are no job for two buttons: a field instead.
  const far = it.el.tag === "stepper" && it.p.max !== undefined && (it.p.max - (it.p.min ?? 0)) / (it.p.step || 1) > 100;
  const tag = far ? "input" : it.el.tag;
  if (tag === "stepper") return <Stepper {...c} large={large} className={appear} />;
  if (tag === "slider") return <SliderRow {...c} className={appear} />;
  if (tag === "choice") return <Choice {...c} className={appear} />;
  return (
    <div className={cn("wg-field", tag === "input" && !far && !isNumberInput(it.p) && it.p.type !== "date" && "wg-field-wide", appear)}>
      <Label {...c} htmlFor={tag === "input" ? `${labelId}-in` : undefined} />
      {tag === "input" ? <TextInput {...c} p={far ? { ...it.p, type: "number" } : it.p} saved={state.get(id)} /> : tag === "select" ? <SelectInput {...c} /> : <SwitchInput {...c} />}
    </div>
  );
}

function Label({ p, labelId, htmlFor, children }: Common & { htmlFor?: string; children?: ReactNode }) {
  const text = p.label ?? p.name ?? "";
  return (
    <div className="min-w-0">
      {htmlFor ? <label id={labelId} htmlFor={htmlFor} className="wg-name">{text}</label> : <div id={labelId} className="wg-name">{text}</div>}
      {p.note && <div className="wg-sub">{p.note}</div>}
      {children}
    </div>
  );
}

function Stepper({ large, className, ...c }: Common & { large: boolean; className: string }) {
  const { p, set, labelId } = c;
  const n = typeof c.value === "number" ? c.value : 0;
  const step = p.step && p.step > 0 ? p.step : 1;
  const lo = p.min ?? 0;
  const hi = p.max ?? 1e9;
  const to = (d: number) => set(Number(Math.min(hi, Math.max(lo, n + d)).toPrecision(12)));
  const name = p.label ?? "value";
  const button = (d: number, off: boolean, icon: ReactNode) => (
    <button type="button" className="wg-round" aria-label={`${d < 0 ? "Less" : "More"}: ${name}`} disabled={off} onClick={() => to(d)}>
      {icon}
    </button>
  );
  const minus = button(-step, n <= lo, <MinusIcon className="size-4" aria-hidden />);
  const plus = button(step, n >= hi, <PlusIcon className="size-4" aria-hidden />);
  if (large) {
    // One question, one number: large, with the buttons at the sides.
    return (
      <div className={cn("wg-stepper-large", className)} role="group" aria-labelledby={labelId}>
        {minus}
        <div className="text-center">
          <output className="wg-count">{withUnit(n, undefined, step)}</output>
          <div id={labelId} className="wg-label">{p.label ?? p.name}{p.unit ? ` (${p.unit})` : ""}</div>
          {(p.detail ?? p.note) && <div className="wg-sub">{p.detail ?? p.note}</div>}
        </div>
        {plus}
      </div>
    );
  }
  return (
    <div className={cn("wg-field", className)} role="group" aria-labelledby={labelId}>
      <Label {...c} />
      <div className="flex shrink-0 items-center gap-2">
        {minus}
        <output className="wg-value min-w-9 text-center">{withUnit(n, p.unit, step)}</output>
        {plus}
      </div>
    </div>
  );
}

function SliderRow({ className, ...c }: Common & { className: string }) {
  const { p, set, labelId } = c;
  const { min, max, step } = limits(p);
  const n = typeof c.value === "number" ? c.value : min;
  const mid = min + (max - min) / 2;
  const even = Math.abs((mid - min) / step - Math.round((mid - min) / step)) < 1e-6;
  const text = withUnit(n, p.unit, step);
  return (
    <div className={cn("wg-slider", className)}>
      <div className="flex items-start justify-between gap-4">
        <Label {...c} />
        <div className="shrink-0 text-right">
          <div className="wg-value">{text}</div>
          {p.detail && <div className="wg-sub tabular-nums">{p.detail}</div>}
        </div>
      </div>
      <Slider.Root value={[n]} min={min} max={max} step={step} onValueChange={(v) => set(v[0] ?? min)} className="wg-slide">
        <Slider.Track className="wg-track">
          <Slider.Range className="wg-range" />
        </Slider.Track>
        <Slider.Thumb className="wg-thumb" aria-labelledby={labelId} aria-valuetext={p.detail ? `${text}, ${p.detail}` : text} />
      </Slider.Root>
      {/* 0 to 100% needs no scale. */}
      {!(min === 0 && max === 100 && p.unit === "%") && <div className="wg-ends" aria-hidden>
        <span>{withUnit(min, p.unit, step)}</span>
        {even && max > min && withUnit(max, p.unit, step).length <= 9 && <span>{withUnit(Number(mid.toPrecision(12)), p.unit, step)}</span>}
        <span>{withUnit(max, p.unit, step)}</span>
      </div>}
    </div>
  );
}

function TextInput({ p, set, value, labelId, saved }: Common & { saved: unknown }) {
  const numeric = isNumberInput(p);
  // What's typed stays as typed while the field has the focus ("1." on the way to "1.5").
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? (numeric ? (saved === "" ? "" : withUnit(Number(value), undefined, p.step ?? 0.01)) : String(value ?? ""));
  useEffect(() => {
    if (!numeric) setDraft(null);
  }, [value, numeric]);
  const unit = p.unit?.trim();
  const before = unit && /^[$€£¥₹]$/.test(unit);
  if (p.type === "date") {
    return <DayPicker id={`${labelId}-in`} labelledBy={labelId} value={String(value ?? "")} onChange={set} clearable align="end" className="h-[38px] w-[158px] text-15" />;
  }
  return (
    <div className={cn("wg-input", numeric && "wg-input-number")}>
      {before && <span aria-hidden>{unit}</span>}
      <input
        id={`${labelId}-in`}
        type="text"
        inputMode={numeric ? "decimal" : undefined}
        value={shown}
        placeholder={p.placeholder}
        autoComplete="off"
        maxLength={numeric ? 20 : 2000}
        onFocus={(e) => numeric && e.target.select()}
        onChange={(e) => {
          const t = e.target.value;
          if (!numeric) return set(t);
          setDraft(t);
          if (!t.trim()) return set("");
          const n = looseNumber(t);
          if (Number.isFinite(n) && (p.min === undefined || n >= p.min) && (p.max === undefined || n <= p.max)) set(n);
        }}
        onBlur={() => {
          const n = looseNumber(draft ?? "");
          if (numeric && Number.isFinite(n)) set(Math.min(p.max ?? Infinity, Math.max(p.min ?? -Infinity, n)));
          setDraft(null);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
        }}
      />
      {unit && !before && <span aria-hidden>{unit}</span>}
    </div>
  );
}

function Choice({ className, ...c }: Common & { className: string }) {
  const { p, set, value, labelId } = c;
  const options = (p.options ?? []).slice(0, 12);
  const at = options.findIndex((o) => String(o.value) === String(value));
  // Short options share one bar; long ones or many get lines of their own.
  const long = options.length > 5 || options.some((o) => o.label.length > 22) || options.reduce((n, o) => n + o.label.length, 0) > 52;
  return (
    <div className={cn("wg-choice", className)}>
      {(p.label || p.note) && <Label {...c} />}
      <RadioGroup.Root
        value={at < 0 ? "" : String(at)}
        onValueChange={(v) => set(options[Number(v)]!.value as string | number | boolean)}
        aria-labelledby={labelId}
        className={long ? "wg-options" : "wg-segments no-scrollbar"}
      >
        {options.map((o, i) => (
          <RadioGroup.Item key={i} value={String(i)} className={long ? "wg-option" : "wg-segment"}>
            {long && <span className="wg-radio" aria-hidden />}
            <span className="min-w-0">{o.label}</span>
          </RadioGroup.Item>
        ))}
      </RadioGroup.Root>
    </div>
  );
}

function SelectInput({ p, set, value, labelId }: Common) {
  const options = (p.options ?? []).slice(0, 200);
  const at = options.findIndex((o) => String(o.value) === String(value));
  return (
    <Select.Root value={at < 0 ? "" : String(at)} onValueChange={(v) => set(options[Number(v)]!.value as string | number | boolean)}>
      <Select.Trigger className="wg-input wg-select" aria-labelledby={labelId}>
        <span className="min-w-0 truncate"><Select.Value placeholder="Choose" /></span>
        <Select.Icon asChild>
          <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        </Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Content position="popper" sideOffset={6} align="end" className="wg-menu z-50 rounded-2xl border bg-popover p-1.5 text-popover-foreground shadow-md">
          <Select.Viewport className="no-scrollbar max-h-[min(320px,var(--radix-select-content-available-height))]">
            {options.map((o, i) => (
              <Select.Item key={i} value={String(i)} className="flex min-h-9 cursor-pointer items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-sm outline-none select-none data-[highlighted]:bg-accent">
                <Select.ItemText>{o.label}</Select.ItemText>
                <Select.ItemIndicator>
                  <CheckIcon className="size-4" />
                </Select.ItemIndicator>
              </Select.Item>
            ))}
          </Select.Viewport>
        </Select.Content>
      </Select.Portal>
    </Select.Root>
  );
}

function SwitchInput({ set, value, labelId }: Common) {
  return (
    <Switch.Root checked={value === true} onCheckedChange={set} aria-labelledby={labelId} className="wg-switch">
      <Switch.Thumb className="wg-switch-thumb" />
    </Switch.Root>
  );
}
