// Choosing a time zone: a button with the city, and under it a list that can be searched. Each city has the time it is there.

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cityOf, findZones, timeZone, type ZoneNow, zoneNow, zonesNow } from "@/lib/time-zone";
import { cn } from "@/lib/utils";
import { CheckIcon, ChevronDownIcon, SearchIcon } from "lucide-react";
import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";

interface Props {
  /** null: the device's, where that can be chosen. */
  value: string | null;
  onChange: (zone: string | null) => void;
  /** Offers "Same as device". */
  device?: boolean;
  labelledBy: string;
  describedBy?: string;
  /** For finding it again when what it says is wrong. */
  field?: string;
  wrong?: boolean;
  className?: string;
}

export function TimeZonePicker({ value, onChange, device, labelledBy, describedBy, field, wrong, className }: Props) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    // (modal: else the list can't be scrolled over the settings' window.)
    <Popover open={open} onOpenChange={setOpen} modal>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-field={field}
          aria-labelledby={`${labelledBy} ${id}`}
          aria-describedby={describedBy}
          aria-invalid={wrong}
          className={cn(
            "flex h-9 w-[220px] shrink-0 items-center gap-2 rounded-xl border border-input pr-2.5 pl-3 text-sm ring-ring/50 outline-none hover:bg-accent focus-visible:border-ring focus-visible:ring-[3px] data-[state=open]:bg-accent max-sm:w-[180px]",
            wrong && "border-destructive",
            className,
          )}
        >
          <span id={id} className="min-w-0 flex-1 truncate text-left" title={value ?? undefined}>
            {value === null ? "Same as device" : cityOf(value).city}
          </span>
          <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        collisionPadding={12}
        className="w-[300px] overflow-hidden p-0"
        // On a phone the keyboard would cover the list before anyone wants to type.
        onOpenAutoFocus={(e) => matchMedia("(pointer: coarse)").matches && e.preventDefault()}
      >
        <List
          value={value}
          device={device}
          onChoose={(zone) => {
            setOpen(false);
            if (zone !== value) onChange(zone);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

function List({ value, device, onChoose }: { value: string | null; device?: boolean; onChoose: (zone: string | null) => void }) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const [at] = useState(() => Date.now());
  const all = useMemo(() => zonesNow(at), [at]);
  const [query, setQuery] = useState("");
  const options = useMemo(() => {
    const own = device && !query.trim() ? zoneNow(timeZone(), at) : null;
    return [...(own ? [{ zone: null, z: own }] : []), ...findZones(all, query).map((z) => ({ zone: z.id as string | null, z }))];
  }, [all, query, device, at]);
  const [active, setActive] = useState(() => Math.max(0, options.findIndex((o) => o.zone === value)));
  const show = (i: number, block: ScrollLogicalPosition) => box.current?.children[i]?.scrollIntoView({ block });
  // It opens where the chosen one is.
  useLayoutEffect(() => show(active, "center"), []); // eslint-disable-line react-hooks/exhaustive-deps

  const move = (e: KeyboardEvent) => {
    const to = { ArrowDown: active + 1, ArrowUp: active - 1, PageDown: active + 7, PageUp: active - 7 }[e.key];
    if (e.key === "Enter") {
      e.preventDefault();
      if (options[active]) onChoose(options[active].zone);
    } else if (to !== undefined && options.length) {
      e.preventDefault();
      const i = Math.min(options.length - 1, Math.max(0, to));
      setActive(i);
      show(i, "nearest");
    }
  };

  return (
    <div onKeyDown={move}>
      <label className="flex h-11 items-center gap-2.5 border-b px-3.5">
        <SearchIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <input
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
            if (box.current) box.current.scrollTop = 0;
          }}
          placeholder="Search for a city"
          aria-label="Search for a time zone"
          role="combobox"
          aria-expanded
          aria-controls={`${id}-list`}
          aria-activedescendant={options.length ? `${id}-${active}` : undefined}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          className="min-w-0 flex-1 bg-transparent text-[16px] outline-none placeholder:text-muted-foreground md:text-sm"
        />
      </label>
      <div ref={box} id={`${id}-list`} role="listbox" aria-label="Time zones" className="thin-scroll h-[min(288px,45dvh)] scroll-py-1.5 overflow-y-auto overscroll-contain p-1.5">
        {options.map(({ zone, z }, i) => (
          <Option key={zone ?? "device"} id={`${id}-${i}`} z={z} device={zone === null} chosen={zone === value} active={i === active} onHover={() => setActive(i)} onChoose={() => onChoose(zone)} />
        ))}
        {!options.length && <p className="px-2.5 py-2 text-sm text-muted-foreground">Nothing found. Try a bigger city nearby.</p>}
      </div>
    </div>
  );
}

function Option({ id, z, device, chosen, active, onHover, onChoose }: { id: string; z: ZoneNow; device: boolean; chosen: boolean; active: boolean; onHover: () => void; onChoose: () => void }) {
  return (
    <div
      id={id}
      role="option"
      aria-selected={chosen}
      title={z.id}
      onPointerMove={active ? undefined : onHover}
      onClick={onChoose}
      className={cn("flex h-9 cursor-pointer items-center gap-2 rounded-lg px-2.5 text-sm select-none", active && "bg-accent")}
    >
      <span className="min-w-0 truncate">{device ? "Same as device" : z.city}</span>
      <span className="min-w-0 shrink-[2] truncate text-[13px] text-muted-foreground">{device ? z.city : z.region}</span>
      <span className="ml-auto shrink-0 text-[13px] text-muted-foreground tabular-nums">{z.time}</span>
      <CheckIcon className={cn("size-4 shrink-0", !chosen && "invisible")} aria-hidden />
    </div>
  );
}
