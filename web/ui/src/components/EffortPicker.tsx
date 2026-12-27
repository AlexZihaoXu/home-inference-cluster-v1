// The Effort picker (reference: INF-1 screenshot 16): a pill in the composer with the current level; it
// opens a card with the level's name, what it means, and a slider whose stops are the levels the model
// supports. The default is the node's.

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Slider } from "@/components/ui/slider";
import { describeEffort } from "@/lib/effort";
import { cn } from "@/lib/utils";
import { useApp } from "@/state";
import { BrainIcon, ChevronDownIcon } from "lucide-react";
import { useState, type CSSProperties } from "react";

/** Where a stop is. The first and last sit half a thumb (size-7 = 1.75rem) in from the track's ends, because Radix
 * keeps the thumb inside. */
const stopAt = (i: number, n: number) => (n > 1 ? `calc(0.875rem + (100% - 1.75rem) * ${i / (n - 1)})` : "50%");
/** Where the fill ends, from the bar's right: behind the knob's centre. Radix's own value ends at the bar's edge at
 * the last stop and shows as a sliver beside the knob. The bar is 2px shorter than the slider on each side. */
const fillRight = (i: number, n: number) => (n > 1 ? `calc(0.875rem - 2px + (100% + 4px - 1.75rem) * ${1 - i / (n - 1)})` : "50%");

/** `below`: on a phone, beside the plus and with a ground like it. */
export function EffortPicker({ below = false }: { below?: boolean }) {
  const { boot, effort, setEffort } = useApp();
  // The knob glides only when the reader moves it: on opening, Radix places it in two steps, which would
  // show as a slide from the left.
  const [glide, setGlide] = useState(false);
  const levels = boot?.node.effort.levels ?? [];
  if (levels.length === 0) return null;
  const index = Math.max(0, levels.findIndex((l) => l.id === effort));
  const current = levels[index]!;
  const choose = (id: string) => {
    setGlide(true);
    setEffort(id);
  };

  return (
    <Popover onOpenChange={(open) => open && setGlide(false)}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn(
            "group/effort flex h-9 shrink-0 items-center gap-1.5 rounded-full px-3 text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground data-[state=open]:bg-muted data-[state=open]:text-foreground",
            below && "bg-muted text-foreground",
          )}
          aria-label={`Effort: ${current.label}`}
        >
          <BrainIcon className="size-4" strokeWidth={1.75} aria-hidden />
          {current.label}
          {!below && <ChevronDownIcon className="size-3.5 transition-transform duration-200 group-data-[state=open]/effort:rotate-180" aria-hidden />}
        </button>
      </PopoverTrigger>
      <PopoverContent align={below ? "start" : "end"} sideOffset={10} className={cn("rounded-3xl px-5 pt-4 pb-3.5", levels.length > 4 ? "w-[300px]" : "w-[272px]")}>
        <div className="mb-3 text-center" aria-live="polite">
          <div className="text-15 leading-5 font-semibold">{current.label}</div>
          <div className="text-13 leading-5 text-muted-foreground">{describeEffort(current.id, current.id === boot?.node.effort.default)}</div>
        </div>
        <div className="relative">
          <Slider
            value={[index]}
            min={0}
            max={levels.length - 1}
            step={1}
            onValueChange={(v) => {
              const l = levels[v[0] ?? 0];
              if (l) choose(l.id);
            }}
            aria-label="Effort"
            style={{ "--fill-right": fillRight(index, levels.length) } as CSSProperties}
            className={cn(
              "h-7 cursor-pointer [&_[data-slot=slider-thumb]]:size-7 [&_[data-slot=slider-thumb]]:border-black/5 [&_[data-slot=slider-thumb]]:shadow-md [&_[data-slot=slider-track]]:mx-[2px] [&_[data-slot=slider-track]]:h-6",
              "[&_[data-slot=slider-range]]:right-(--fill-right)!",
              glide && "effort-glide",
            )}
          />
          {/* Stop dots, above the thumb: in the icon color on the filled part, dark on the thumb and on the rest. */}
          <div className="pointer-events-none absolute inset-0" aria-hidden>
            {levels.map((l, i) => (
              <span
                key={l.id}
                style={{ left: stopAt(i, levels.length) }}
                className={cn(
                  "absolute top-1/2 size-[6px] -translate-x-1/2 -translate-y-1/2 rounded-full",
                  i < index ? "bg-primary-icon/75" : i === index ? "bg-(--primary-knob)" : "bg-muted-foreground/45 dark:bg-muted-foreground/70",
                )}
              />
            ))}
          </div>
        </div>
        {/* Each label is centred on its stop. */}
        <div className="relative mt-1.5 h-5 text-13 leading-5 text-muted-foreground">
          {levels.map((l, i) => (
            <button
              key={l.id}
              type="button"
              tabIndex={-1}
              onClick={() => choose(l.id)}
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
