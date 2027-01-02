// Choosing a day: a button that looks like a field, and under it a calendar. The month above it opens the months, and the year above
// those the years, for a day long ago.

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { addMonths, canTurn, cells, COLUMNS, dayOf, isDay, keyTo, longDay, PAGE, partOf, titleOf, type View, within } from "@/lib/calendar";
import { cn } from "@/lib/utils";
import { CalendarIcon, ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

interface Props {
  /** "2027-01-02", or "" for none. */
  value: string;
  onChange: (day: string) => void;
  min?: string;
  max?: string;
  id?: string;
  label?: string;
  labelledBy?: string;
  describedBy?: string;
  /** For finding it again when what it says is wrong. */
  field?: string;
  wrong?: boolean;
  disabled?: boolean;
  /** Offers to choose none again. */
  clearable?: boolean;
  /** The edge of the button that the calendar lines up with. */
  align?: "start" | "end";
  className?: string;
}

export function DayPicker({ value, onChange, min = "1900-01-01", max = "2199-12-31", id, label, labelledBy, describedBy, field, wrong, disabled, clearable, align = "start", className }: Props) {
  const [open, setOpen] = useState(false);
  const own = useId();
  const day = isDay(value) ? value : "";
  const choose = (d: string) => {
    setOpen(false);
    if (d !== value) onChange(d);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          id={id}
          type="button"
          disabled={disabled}
          data-field={field}
          aria-label={label && `${label}: ${day ? longDay(day) : "no day"}`}
          aria-labelledby={labelledBy && `${labelledBy} ${own}`}
          aria-describedby={describedBy}
          aria-invalid={wrong}
          className={cn(
            "flex h-9 w-[150px] shrink-0 items-center gap-2 rounded-xl border border-input pr-2.5 pl-3 text-sm tabular-nums ring-ring/50 outline-none hover:bg-accent focus-visible:border-ring focus-visible:ring-[3px] disabled:pointer-events-none disabled:opacity-50 data-[state=open]:bg-accent",
            wrong && "border-destructive",
            className,
          )}
        >
          <span id={own} className={cn("min-w-0 flex-1 truncate text-left", !day && "text-muted-foreground")}>
            {day ? longDay(day) : "Pick a day"}
          </span>
          <CalendarIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent align={align} collisionPadding={12} className="w-[278px] p-3" aria-label="Calendar" onOpenAutoFocus={(e) => e.preventDefault()}>
        <Calendar value={day} min={min} max={max} onChoose={choose} />
        {clearable && day && (
          <button type="button" onClick={() => choose("")} className="mt-2 h-8 w-full rounded-lg text-13 text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:bg-accent">
            Clear
          </button>
        )}
      </PopoverContent>
    </Popover>
  );
}

const UP: Record<View, View | null> = { days: "months", months: "years", years: null };
const DOWN: Record<View, View | null> = { years: "months", months: "days", days: null };
const UNIT: Record<View, string> = { days: "month", months: "year", years: "years" };
const WEEK = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function Calendar({ value, min, max, onChoose }: { value: string; min: string; max: string; onChoose: (day: string) => void }) {
  const [today] = useState(() => dayOf(new Date()));
  const [at, setAt] = useState(() => within(value || today, min, max));
  const [view, setView] = useState<View>("days");
  const grid = useRef<HTMLDivElement>(null);
  // The cell it is at takes the focus when it opens, for a key and for another view, but not when a page is turned with the arrows.
  const take = useRef(true);
  useLayoutEffect(() => {
    if (take.current) grid.current?.querySelector<HTMLElement>("[tabindex='0']")?.focus({ preventScroll: true });
    take.current = false;
  }, [at, view]);

  const go = (day: string, focus: boolean, to: View = view) => {
    take.current = focus;
    setAt(within(day, min, max));
    setView(to);
  };
  const onKey = (e: KeyboardEvent) => {
    const to = keyTo(e.key, e.shiftKey, at, view);
    if (to === null) return;
    e.preventDefault();
    e.stopPropagation();
    go(to, true);
  };

  const all = cells(at, view, min, max);
  const rows = Array.from({ length: all.length / COLUMNS[view] }, (_, i) => all.slice(i * COLUMNS[view], (i + 1) * COLUMNS[view]));
  const title = titleOf(at, view);
  const up = UP[view];
  const arrow = (way: -1 | 1) => (
    <button
      type="button"
      aria-label={`${way < 0 ? "Previous" : "Next"} ${UNIT[view]}`}
      disabled={!canTurn(at, view, way, min, max)}
      onClick={() => go(addMonths(at, way * PAGE[view]), false)}
      className="flex size-8 items-center justify-center rounded-full text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:bg-accent disabled:pointer-events-none disabled:opacity-30"
    >
      {way < 0 ? <ChevronLeftIcon className="size-4" aria-hidden /> : <ChevronRightIcon className="size-4" aria-hidden />}
    </button>
  );
  return (
    <>
      <div className="mb-1 flex items-center">
        <button
          type="button"
          disabled={!up}
          onClick={() => up && go(at, true, up)}
          className="flex h-8 items-center gap-1 rounded-lg px-2.5 text-sm font-medium tabular-nums outline-none enabled:hover:bg-accent focus-visible:bg-accent"
        >
          <span aria-live="polite">{title}</span>
          {up && <ChevronDownIcon className="size-4 text-muted-foreground" aria-hidden />}
        </button>
        <div className="ml-auto flex">
          {arrow(-1)}
          {arrow(1)}
        </div>
      </div>
      {/* As high in every view. */}
      <div ref={grid} role="grid" aria-label={title} onKeyDown={onKey} className="flex h-[244px] flex-col tabular-nums select-none">
        {view === "days" && (
          <div role="row" className="grid h-7 shrink-0 grid-cols-7 items-center text-center text-12 text-muted-foreground">
            {WEEK.map((d) => (
              <span key={d} role="columnheader" aria-label={d}>
                {d.slice(0, 2)}
              </span>
            ))}
          </div>
        )}
        {rows.map((row) => (
          <div key={row[0]!.name} role="row" className={cn("grid flex-1", view === "days" ? "grid-cols-7" : "grid-cols-3 gap-x-1")}>
            {row.map((c) => {
              const same = (d: string) => d !== "" && partOf(d, view) === partOf(c.day, view);
              const chosen = same(value);
              return (
                <button
                  key={c.name}
                  type="button"
                  role="gridcell"
                  tabIndex={same(at) ? 0 : -1}
                  aria-label={c.name}
                  aria-selected={chosen}
                  aria-current={same(today) ? "date" : undefined}
                  disabled={c.off}
                  onClick={() => {
                    const down = DOWN[view];
                    if (down) go(c.day, true, down);
                    else onChoose(c.day);
                  }}
                  className={cn(
                    "flex items-center justify-center text-sm ring-ring/50 outline-none focus-visible:ring-[3px] disabled:pointer-events-none disabled:opacity-35",
                    view === "days" ? "mx-auto size-9 rounded-full" : "my-auto h-11 rounded-xl",
                    c.other && "text-muted-foreground",
                    same(today) && "font-semibold text-link",
                    chosen ? "bg-primary font-medium text-primary-foreground" : "hover:bg-accent",
                  )}
                >
                  {c.text}
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </>
  );
}
