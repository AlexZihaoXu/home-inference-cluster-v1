// Which days the usage pages show: the usual periods as a list, and days of one's own below them.

import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { useId, useState, type KeyboardEvent } from "react";
import { dayOf, type Period, periodLabel, PRESETS, rangeLabel } from "./period";

const today = () => dayOf(new Date());
const daysAgo = (n: number) => {
  const d = new Date();
  return dayOf(new Date(d.getFullYear(), d.getMonth(), d.getDate() - n));
};
/** The days of a preset, to show beside its name. */
const daysOf: Record<(typeof PRESETS)[number]["kind"], () => string> = {
  today: () => rangeLabel(today(), today()),
  "7d": () => rangeLabel(daysAgo(6), today()),
  "30d": () => rangeLabel(daysAgo(29), today()),
  month: () => rangeLabel(`${today().slice(0, 8)}01`, today()),
  all: () => "",
};

export function PeriodPicker({ value, onChange }: { value: Period; onChange: (p: Period) => void }) {
  const [open, setOpen] = useState(false);
  const pick = (p: Period) => {
    setOpen(false);
    onChange(p);
  };
  // Up and down go through the list, like in a menu.
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>("button")];
    const at = rows.indexOf(document.activeElement as HTMLElement);
    e.preventDefault();
    rows[(at + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length]?.focus();
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" className="h-8 shrink-0 gap-1.5 rounded-full pr-2.5 pl-3.5 font-medium data-[state=open]:bg-accent" aria-label={`Period: ${periodLabel(value)}`}>
          {periodLabel(value)}
          <ChevronDownIcon className="text-muted-foreground" aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[272px] p-0" aria-label="Period">
        <div className="p-1.5" onKeyDown={onKey}>
          {PRESETS.map((p) => (
            <button
              key={p.kind}
              type="button"
              aria-pressed={value.kind === p.kind}
              onClick={() => pick({ kind: p.kind })}
              className="flex h-9 w-full items-center gap-2 rounded-lg px-2.5 text-left text-sm outline-none hover:bg-accent focus-visible:bg-accent"
            >
              {p.label}
              <span className="ml-auto text-[13px] text-muted-foreground tabular-nums">{daysOf[p.kind]()}</span>
              <CheckIcon className={cn("size-4 shrink-0", value.kind !== p.kind && "invisible")} strokeWidth={2.5} aria-hidden />
            </button>
          ))}
        </div>
        <OwnDays key={String(open)} value={value} onPick={pick} />
      </PopoverContent>
    </Popover>
  );
}

function OwnDays({ value, onPick }: { value: Period; onPick: (p: Period) => void }) {
  const id = useId();
  const [from, setFrom] = useState(value.kind === "custom" ? value.from : daysAgo(13));
  const [to, setTo] = useState(value.kind === "custom" ? value.to : today());
  const wrong = !from || !to ? "Pick both days." : from > to ? "The first day is after the last one." : null;
  const field = "h-9 w-full min-w-0 rounded-xl border border-input bg-transparent px-2.5 text-[13px] tabular-nums outline-none focus:border-ring focus:ring-[3px] focus:ring-ring/50 max-md:text-[16px]";
  return (
    <form
      className="border-t p-4 pt-3"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (!wrong) onPick({ kind: "custom", from, to });
      }}
    >
      <div className="flex flex-col gap-2">
        {([["From", from, setFrom], ["To", to, setTo]] as const).map(([label, day, set]) => (
          <div key={label} className="flex items-center gap-3">
            <label htmlFor={`${id}-${label}`} className="w-9 shrink-0 text-[13px] text-muted-foreground">
              {label}
            </label>
            <input id={`${id}-${label}`} type="date" value={day} min="2020-01-01" max={today()} onChange={(e) => set(e.target.value)} className={field} aria-invalid={!!wrong} aria-describedby={`${id}-note`} />
          </div>
        ))}
      </div>
      <div className="mt-3 flex min-h-8 items-center justify-between gap-3">
        <span id={`${id}-note`} role="alert" className="text-[13px] leading-[18px] text-destructive">
          {wrong}
        </span>
        <Button type="submit" variant={value.kind === "custom" ? "default" : "outline"} className="h-8 shrink-0 rounded-full px-3.5" disabled={!!wrong}>
          Show
        </Button>
      </div>
    </form>
  );
}
