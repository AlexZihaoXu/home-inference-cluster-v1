// The Effort picker (reference screenshot 03): a pill in the composer that opens a slider whose
// stops are the levels the model supports. Default Low.

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Slider } from "@/components/ui/slider";
import { cn } from "@/lib/utils";
import { useApp } from "@/state";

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
            "h-9 shrink-0 rounded-full px-3 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground data-[state=open]:bg-muted data-[state=open]:text-foreground",
            className,
          )}
          aria-label={`Effort: ${current.label}`}
        >
          {current.label}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[280px] px-4 pt-3 pb-3">
        <div className="mb-3 text-center">
          <span className="font-semibold">Effort</span> <span className="text-muted-foreground">{current.label}</span>
        </div>
        <div className="relative px-1">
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
            className="effort-slider [&_[data-slot=slider-range]]:bg-primary/25 [&_[data-slot=slider-thumb]]:size-6 [&_[data-slot=slider-thumb]]:border-border [&_[data-slot=slider-thumb]]:shadow-md [&_[data-slot=slider-track]]:h-7 [&_[data-slot=slider-track]]:bg-muted"
          />
          {/* Stop dots */}
          <div className="pointer-events-none absolute inset-x-[13px] top-1/2 flex -translate-y-1/2 justify-between">
            {levels.map((l, i) => (
              <span key={l.id} className={cn("size-1 rounded-full bg-muted-foreground/60", i === index && "opacity-0")} />
            ))}
          </div>
        </div>
        {/* Each label is centred on its stop: the first and last dots sit 13 px + 0.125 rem in (inset-x-[13px] and half a dot). */}
        <div className="relative mt-2 h-[18px] text-[12px] leading-[18px] text-muted-foreground">
          {levels.map((l, i) => (
            <button
              key={l.id}
              type="button"
              onClick={() => setEffort(l.id)}
              style={{ left: levels.length > 1 ? `calc(13px + 0.125rem + (100% - 26px - 0.25rem) * ${i / (levels.length - 1)})` : "50%" }}
              className={cn("absolute top-0 -translate-x-1/2 whitespace-nowrap hover:text-foreground", i === index && "font-medium text-foreground")}
            >
              {l.label}
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}
