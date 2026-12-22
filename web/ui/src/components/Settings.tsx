// The settings dialog, opened from the account row in the sidebar. The page behind it is only lightly
// dimmed, so a change shows there at once. One section for now; another is one more entry in SECTIONS.

import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { resetAppearance, setAppearance, useAppearance } from "@/lib/appearance";
import { parseHex } from "@/lib/color";
import { setPrefs, usePrefs } from "@/lib/prefs";
import { presetById, PRESETS, SWATCHES, tokens, type Mode, type Preset, type PresetId } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { CheckIcon, ChevronDownIcon, XIcon } from "lucide-react";
import { DropdownMenu as MenuPrimitive, RadioGroup, Switch } from "radix-ui";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

const SECTIONS: { id: string; title: string; description: string; Body: () => ReactNode }[] = [
  { id: "appearance", title: "Appearance", description: "Choose the colors you see. Saved in this browser.", Body: AppearanceSettings },
  { id: "answers", title: "Answers", description: "How replies are written. Saved in this browser.", Body: AnswerSettings },
];

/** The id of the button that opens this. */
export const SETTINGS_BUTTON = "settings-button";

export function SettingsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        overlayClassName="bg-black/30"
        onCloseAutoFocus={(e) => {
          // Back to the account row (it isn't a Radix trigger); on a phone the drawer it was in is closed.
          e.preventDefault();
          document.getElementById(SETTINGS_BUTTON)?.focus();
        }}
        className="flex max-h-[min(86dvh,760px)] flex-col gap-0 overflow-hidden rounded-2xl p-0 max-sm:h-[calc(100dvh-24px)] max-sm:max-h-none max-sm:max-w-[calc(100%-16px)] sm:max-w-[660px]"
      >
        <header className="flex h-[56px] shrink-0 items-center justify-between border-b pr-[7px] pl-5 sm:pr-[10px] sm:pl-6">
          <DialogTitle>Settings</DialogTitle>
          <DialogDescription className="sr-only">Changes apply right away.</DialogDescription>
          <DialogClose asChild>
            <Button variant="ghost" size="icon" aria-label="Close" className="text-muted-foreground">
              <XIcon className="size-[18px]" />
            </Button>
          </DialogClose>
        </header>
        <div className="thin-scroll min-h-0 flex-1 overflow-y-auto px-5 pt-5 pb-3 sm:px-6">
          {SECTIONS.map(({ id, title, description, Body }) => (
            <section key={id} aria-labelledby={`settings-${id}`} className="not-first:mt-5">
              <h3 id={`settings-${id}`} className="text-base leading-6 font-semibold">
                {title}
              </h3>
              <p className="mt-0.5 mb-4 text-sm text-muted-foreground">{description}</p>
              <Body />
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** One setting: its name and what it does on the left, the control on the right (`below`: under them on a phone). */
function Row({ id, title, description, below, children }: { id: string; title: string; description: string; below?: boolean; children: ReactNode }) {
  return (
    <div className={cn("flex items-center justify-between gap-4 border-t py-[14px]", below && "max-sm:flex-col max-sm:items-stretch max-sm:gap-3")}>
      <div className="min-w-0">
        <div id={id} className="text-sm leading-5 font-medium">
          {title}
        </div>
        <div className="mt-0.5 text-[13px] leading-[18px] text-muted-foreground">{description}</div>
      </div>
      {children}
    </div>
  );
}

/** The ring on the selected choice: inside its edge, so the choices stay lined up with the row. */
const SELECTED = "outline-2 -outline-offset-2 outline-ring outline-solid";

function AppearanceSettings() {
  const now = useAppearance();
  const preset = presetById(now.preset);
  const id = useId();
  return (
    <>
      <Row id={`${id}-mode`} title="Color mode" description="Light, dark, or the same as your device" below>
        <ModePicker mode={now.mode} preset={preset} accent={now.accent} labelledBy={`${id}-mode`} />
      </Row>
      <Row id={`${id}-theme`} title="Theme" description="A set of colors, with a light and a dark version">
        <ThemePicker preset={preset} dark={now.dark} labelledBy={`${id}-theme`} />
      </Row>
      <Row id={`${id}-accent`} title="Accent" description="Buttons, links, the slider and selected things" below>
        <AccentPicker accent={now.accent} own={(now.dark ? preset.dark : preset.light).accent} labelledBy={`${id}-accent`} />
      </Row>
      <Row id={`${id}-reset`} title="Reset to defaults" description="Your device's light or dark mode, the Default theme and its own accent">
        <Button variant="outline" className="h-8 shrink-0 rounded-full px-3.5" onClick={resetAppearance} aria-describedby={`${id}-reset`}>
          Reset
        </Button>
      </Row>
    </>
  );
}

function AnswerSettings() {
  const { widgets } = usePrefs();
  const id = useId();
  return (
    <Row id={`${id}-widgets`} title="Widgets" description="Calculators, graphs, charts, checklists, diagrams, quizzes and small apps inside answers, where they help">
      <Switch.Root checked={widgets} onCheckedChange={(on) => setPrefs({ widgets: on })} aria-labelledby={`${id}-widgets`} className="wg-switch">
        <Switch.Thumb className="wg-switch-thumb" />
      </Switch.Root>
    </Row>
  );
}

const MODES: { id: Mode; label: string }[] = [
  { id: "system", label: "System" },
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
];

function ModePicker({ mode, preset, accent, labelledBy }: { mode: Mode; preset: Preset; accent: string | null; labelledBy: string }) {
  return (
    <RadioGroup.Root
      value={mode}
      onValueChange={(v) => setAppearance({ mode: v as Mode })}
      orientation="horizontal"
      aria-labelledby={labelledBy}
      className="flex shrink-0 gap-3.5"
    >
      {MODES.map((m) => (
        <RadioGroup.Item key={m.id} value={m.id} className="group/mode flex flex-col items-center gap-2 text-[13px] leading-4 text-muted-foreground outline-none data-[state=checked]:text-foreground max-sm:flex-1">
          <span className="relative block h-[60px] w-[88px] overflow-hidden rounded-[10px] ring-ring/50 group-focus-visible/mode:ring-[3px] max-sm:w-full">
            <Preview preset={preset} dark={m.id === "dark"} accent={accent} />
            {m.id === "system" && (
              <span className="absolute inset-0 [clip-path:inset(0_0_0_50%)]">
                <Preview preset={preset} dark accent={accent} />
              </span>
            )}
            {/* The previews would cover an outline. */}
            {mode === m.id && <span className="absolute inset-0 rounded-[10px] border-2 border-ring" />}
          </span>
          <span className="group-data-[state=checked]/mode:font-medium">{m.label}</span>
        </RadioGroup.Item>
      ))}
    </RadioGroup.Root>
  );
}

/** The app in miniature, in a preset's colors: sidebar, a bubble, an answer, the composer. */
function Preview({ preset, dark, accent }: { preset: Preset; dark: boolean; accent: string | null }) {
  const t = tokens(preset, dark, accent);
  const line = (width: string, color = t["muted-foreground"], opacity = 0.55) => (
    <span className="block h-[3px] rounded-full" style={{ width, background: color, opacity }} />
  );
  return (
    <span aria-hidden className="absolute inset-0 flex overflow-hidden rounded-[10px] border" style={{ background: t.background, borderColor: t["table-rule"] }}>
      <span className="flex w-[24%] flex-col gap-[5px] border-r px-[5px] pt-[8px]" style={{ background: t.sidebar, borderColor: t.border }}>
        {line("100%")}
        {line("70%")}
        {line("85%")}
      </span>
      <span className="flex flex-1 flex-col px-[7px] pt-[7px] pb-[6px]">
        <span className="ml-auto block h-[7px] w-[45%] rounded-full" style={{ background: t.primary, boxShadow: `inset 0 0 0 1px ${t["primary-edge"]}` }} />
        <span className="mt-[6px] flex flex-col gap-[4px]">
          {line("85%")}
          {line("60%")}
        </span>
        <span className="mt-auto flex h-[11px] items-center justify-end rounded-full border pr-[2px]" style={{ background: t.card, borderColor: t.border }}>
          <span className="block size-[6px] rounded-full" style={{ background: t.primary, boxShadow: `inset 0 0 0 1px ${t["primary-edge"]}` }} />
        </span>
      </span>
    </span>
  );
}

/** "Aa" in a preset's own colors. */
function Sample({ preset, dark }: { preset: Preset; dark: boolean }) {
  const t = tokens(preset, dark, null);
  return (
    <span
      aria-hidden
      className="flex size-[26px] shrink-0 items-center justify-center rounded-full border text-[12px] leading-none font-semibold"
      style={{ background: t.background, color: t.link, borderColor: t["table-rule"] }}
    >
      Aa
    </span>
  );
}

function ThemePicker({ preset, dark, labelledBy }: { preset: Preset; dark: boolean; labelledBy: string }) {
  const id = useId();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-labelledby={`${labelledBy} ${id}`}
          className="flex h-[38px] w-[168px] shrink-0 items-center gap-2 rounded-full border pr-3 pl-[5px] text-sm ring-ring/50 outline-none hover:bg-accent focus-visible:border-ring focus-visible:ring-[3px] data-[state=open]:bg-accent"
        >
          <Sample preset={preset} dark={dark} />
          <span id={id} className="flex-1 text-left">
            {preset.name}
          </span>
          <ChevronDownIcon className="size-4 text-muted-foreground" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-[200px] rounded-2xl p-1.5">
        <MenuPrimitive.RadioGroup value={preset.id} onValueChange={(v) => setAppearance({ preset: v as PresetId })}>
          {PRESETS.map((p) => (
            <MenuPrimitive.RadioItem
              key={p.id}
              value={p.id}
              className="flex h-[40px] cursor-pointer items-center gap-2.5 rounded-lg px-2 text-sm outline-none select-none focus:bg-accent"
            >
              <Sample preset={p} dark={dark} />
              <span className="flex-1">{p.name}</span>
              <MenuPrimitive.ItemIndicator>
                <CheckIcon className="size-4" />
              </MenuPrimitive.ItemIndicator>
            </MenuPrimitive.RadioItem>
          ))}
        </MenuPrimitive.RadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const OWN = "own";

function AccentPicker({ accent, own, labelledBy }: { accent: string | null; own: string; labelledBy: string }) {
  const custom = accent !== null && !SWATCHES.some((s) => s.color === accent);
  const focus = "ring-ring/50 outline-none focus-visible:ring-[3px]";
  return (
    <div className="flex shrink-0 flex-col gap-3 sm:items-end">
      <RadioGroup.Root
        // A custom color is none of these ("" checks nothing).
        value={accent === null ? OWN : custom ? "" : accent}
        onValueChange={(v) => setAppearance({ accent: v === OWN ? null : v })}
        orientation="horizontal"
        aria-labelledby={labelledBy}
        className="flex items-center gap-2.5 max-sm:justify-between max-sm:gap-1.5"
      >
        <RadioGroup.Item
          value={OWN}
          className={cn("flex h-[30px] shrink-0 items-center gap-2 rounded-full border pr-3 pl-2 text-[13px] hover:bg-accent", focus, accent === null && SELECTED)}
        >
          <span className="size-[14px] rounded-full" style={{ background: own }} aria-hidden />
          Theme&apos;s own
        </RadioGroup.Item>
        {SWATCHES.map((s) => (
          <RadioGroup.Item
            key={s.color}
            value={s.color}
            aria-label={s.name}
            title={s.name}
            className={cn("flex size-[26px] shrink-0 items-center justify-center rounded-full", focus, accent === s.color && SELECTED)}
          >
            {/* Selected, the dot shrinks to leave a gap inside the ring. */}
            <span className={cn("rounded-full", accent === s.color ? "size-[16px]" : "size-full")} style={{ background: s.color }} aria-hidden />
          </RadioGroup.Item>
        ))}
      </RadioGroup.Root>
      <CustomAccent color={accent ?? own} selected={custom} />
    </div>
  );
}

/** Any color: the browser's color picker behind the dot, or typed as hex. Shows the accent in use. */
function CustomAccent({ color, selected }: { color: string; selected: boolean }) {
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  /** What's being typed, until it's a color and the field is left. */
  const [draft, setDraft] = useState<string | null>(null);
  const [left, setLeft] = useState(false);
  useEffect(() => {
    // Changed elsewhere (a swatch, the theme, Reset): forget what was typed.
    if (document.activeElement !== field.current) setDraft(null);
  }, [color, selected]);

  const digits = (draft ?? "").trim().replace(/^#/, "");
  const wrong = draft !== null && (/[^0-9a-f]/i.test(digits) || digits.length > 6 || (left && !parseHex(draft)));
  const finish = () => {
    const c = draft === null ? null : parseHex(draft);
    if (c && c !== color) setAppearance({ accent: c });
    if (c || !digits) setDraft(null);
    setLeft(true);
  };

  return (
    <div className="flex items-center gap-2.5 text-[13px]">
      <label id={`${id}-label`} htmlFor={id} aria-live="polite" className={wrong ? "text-destructive" : "text-muted-foreground"}>
        {wrong ? "Use a color like #2B70E4" : "Custom"}
      </label>
      <div
        className={cn(
          "flex h-[30px] items-center rounded-full border border-input pr-3 pl-[7px] ring-ring/50 has-[input[type=text]:focus]:border-ring has-[input[type=text]:focus]:ring-[3px]",
          selected && !wrong && SELECTED,
          wrong && "border-destructive",
        )}
      >
        <span className="relative size-[16px] shrink-0 rounded-full border border-foreground/25 ring-ring has-focus-visible:ring-2" style={{ background: color }}>
          <input
            type="color"
            value={color}
            aria-label="Pick a custom accent color"
            onChange={(e) => {
              setDraft(null);
              setAppearance({ accent: e.target.value });
            }}
            className="absolute -inset-[7px] size-[30px] cursor-pointer opacity-0"
          />
        </span>
        <input
          ref={field}
          id={id}
          type="text"
          value={draft ?? color.toUpperCase()}
          spellCheck={false}
          autoComplete="off"
          autoCapitalize="characters"
          maxLength={9}
          aria-invalid={wrong}
          aria-label="Custom accent color as hex"
          onFocus={() => setLeft(false)}
          onChange={(e) => {
            setDraft(e.target.value);
            // Six digits apply while typing; the short form (#c75) could be the start of a longer one.
            const c = parseHex(e.target.value);
            if (c && e.target.value.trim().length >= 6) setAppearance({ accent: c });
          }}
          onBlur={finish}
          onKeyDown={(e) => e.key === "Enter" && finish()}
          className="w-[72px] bg-transparent pl-2 font-mono text-[13px] outline-none max-sm:h-[30px]"
        />
      </div>
    </div>
  );
}
