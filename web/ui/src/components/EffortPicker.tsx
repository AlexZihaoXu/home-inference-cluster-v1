// The Effort picker (reference: INF-1 screenshot 16): a pill in the composer with the current level; it
// opens a card with the level's name, what it means, and a slider whose stops are the levels the model
// supports. Default Low.

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Slider } from "@/components/ui/slider";
import { describeEffort } from "@/lib/effort";
import { cn } from "@/lib/utils";
import { useApp } from "@/state";
import { BrainIcon, ChevronDownIcon } from "lucide-react";

/** Where a stop is. The first and last sit half a thumb (size-7 = 1.75rem) in from the track's ends, because Radix
 * keeps the thumb inside. */
const stopAt = (i: number, n: number) => (n > 1 ? `calc(0.875rem + (100% - 1.75rem) * ${i / (n - 1)})` : "50%");

export function EffortPicker({ className }: { className?: string }) {
  const { boot, effort, setEffort } = useApp();
  const levels = boot?.node.effort.levels ?? [];
  if (levels.length === 0) return null;
  const index = Math.max(0, levels.findIndex((l) => l.id === effort));
  const current = levels[index]!;

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn(
            "group/effort flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-muted px-3 font-medium text-foreground transition-colors hover:bg-[#e6e3dd] data-[state=open]:bg-[#e6e3dd]",
            className,
          )}
          aria-label={`Effort: ${current.label}`}
        >
          <BrainIcon className="size-4" strokeWidth={1.75} aria-hidden />
          {current.label}
          <ChevronDownIcon className="size-3.5 transition-transform duration-200 group-data-[state=open]/effort:rotate-180" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={10} className="w-[272px] rounded-3xl px-5 pt-4 pb-3.5">
        <div className="mb-3 text-center" aria-live="polite">
          <div className="text-[15px] leading-5 font-semibold">{current.label}</div>
          <div className="text-[13px] leading-5 text-muted-foreground">{describeEffort(current.id, current.id === boot?.node.effort.default)}</div>
        </div>
        <div className="relative">
          <Slider
            value={[index]}
            min={0}
            max={levels.length - 1}
            step={1}
            onValueChange={(v) => {
              const l = levels[v[0] ?? 0];
              if (l) setEffort(l.id);
            }}
            aria-label="Effort"
            className="effort-slider h-7 cursor-pointer [&_[data-slot=slider-thumb]]:size-7 [&_[data-slot=slider-thumb]]:border-black/5 [&_[data-slot=slider-thumb]]:shadow-md [&_[data-slot=slider-track]]:h-6"
          />
          {/* Stop dots, above the thumb: light on the filled part, dark on the thumb and on the rest. */}
          <div className="pointer-events-none absolute inset-0" aria-hidden>
            {levels.map((l, i) => (
              <span
                key={l.id}
                style={{ left: stopAt(i, levels.length) }}
                className={cn(
                  "absolute top-1/2 size-[6px] -translate-x-1/2 -translate-y-1/2 rounded-full transition-colors duration-200",
                  i < index ? "bg-white/75" : i === index ? "bg-primary" : "bg-muted-foreground/45",
                )}
              />
            ))}
          </div>
        </div>
        {/* Each label is centred on its stop. */}
        <div className="relative mt-1.5 h-5 text-[13px] leading-5 text-muted-foreground">
          {levels.map((l, i) => (
            <button
              key={l.id}
              type="button"
              tabIndex={-1}
              onClick={() => setEffort(l.id)}
              style={{ left: stopAt(i, levels.length) }}
              className={cn("absolute top-0 -translate-x-1/2 whitespace-nowrap transition-colors hover:text-foreground", i === index && "font-semibold text-foreground")}
            >
              {l.label}
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}
