// The button that reads a text aloud, in the row under an answer and beside the voice in the settings. One button, three states:
//   a speaker                     press it to hear the text
//   a square in a turning arc     the sound is being made
//   a square in a ring            it's being read; the ring is as strong as the voice is loud
// A press on the square stops at once.

import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { Voice } from "@/lib/api";
import { prefs, usePrefs } from "@/lib/prefs";
import { cn } from "@/lib/utils";
import { useApp } from "@/state";
import { Volume2Icon } from "lucide-react";
import { useEffect, useMemo, useRef } from "react";
import { loudness, type Phase, read, stop, stopReading, useReading } from "./player";
import "./read-aloud.css";
import { hasScript, piecesOf, scriptOf, type Sentence } from "./text";

const WORDS = { off: "Read aloud", getting: "Getting ready to read. Press to stop", reading: "Stop reading" } as const;

/** The chosen one, or the first if it isn't there any more. */
export const voiceOf = (voices: readonly Voice[], chosen: string | null) => voices.find((v) => v.id === chosen) ?? voices[0];

/** `make`: the pieces, once it's pressed; null: they can't be read, and it says so. */
export function ReadButton({ id, make, label = WORDS.off, className }: { id: string; make: () => Sentence[] | null; label?: string; className?: string }) {
  const { boot, notify } = useApp();
  const phase = useReading(id);
  // Whoever leaves the chat, or the settings, doesn't hear the rest.
  useEffect(() => () => stopReading(id), [id]);
  const voices = boot?.voices ?? [];
  if (!voices.length) return null;
  const press = () => {
    if (phase) return stop();
    // In the press itself, which is when a browser lets a page play.
    read(id, () => {
      const pieces = make();
      if (!pieces) throw new Error("Only English can be read aloud for now.");
      return pieces;
    }, voiceOf(voices, prefs().voice)!.id, notify);
  };
  const words = phase ? WORDS[phase] : label;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          className={cn("size-7 shrink-0 text-muted-foreground hover:text-foreground", phase && "text-foreground", className)}
          aria-label={words}
          data-read-aloud={phase ?? "off"}
          onClick={press}
        >
          {phase ? <StopIcon phase={phase} /> : <Volume2Icon className="size-4" />}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{phase === "getting" ? "Getting ready" : words}</TooltipContent>
    </Tooltip>
  );
}

/** Under an answer; nothing where there is nothing to read. */
export function ReadAnswer({ id, answer }: { id: string; answer: string }) {
  const there = useMemo(() => hasScript(answer), [answer]);
  if (!there) return null;
  return (
    <ReadButton
      id={id}
      make={() => {
        const { sentences, english } = scriptOf(answer);
        return english ? piecesOf(sentences) : null;
      }}
    />
  );
}

/** In the settings: a sentence in the chosen voice. Another one that is chosen meanwhile goes on with it. */
export function HearVoice() {
  const { voice } = usePrefs();
  const { boot, notify } = useApp();
  const id = "voice";
  const chosen = voiceOf(boot?.voices ?? [], voice);
  const make = () => [{ text: `Hello, I'm ${chosen!.name}. This is how I read your answers.`, pause: 0 }];
  const heard = useRef(chosen?.id);
  const phase = useReading(id);
  useEffect(() => {
    if (heard.current === chosen?.id) return;
    heard.current = chosen?.id;
    if (phase && chosen) read(id, make, chosen.id, notify);
  }, [chosen?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // Its sign ends where the other rows end.
  return <ReadButton id={id} make={make} label="Hear this voice" className="-mr-1.5" />;
}

function StopIcon({ phase }: { phase: Phase }) {
  const ring = useRef<SVGCircleElement>(null);
  useEffect(() => {
    if (phase !== "reading" || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let frame = 0, level = 0;
    const draw = () => {
      // Up quickly, down slowly, like a meter.
      const to = loudness();
      level += (to - level) * (to > level ? 0.35 : 0.09);
      ring.current?.style.setProperty("--loud", level.toFixed(3));
      frame = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(frame);
  }, [phase]);
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="read-icon size-4" data-phase={phase} aria-hidden>
      <circle cx="12" cy="12" r="10" className="read-track" />
      <circle ref={ring} cx="12" cy="12" r="10" pathLength="100" className="read-ring" />
      <rect x="8.5" y="8.5" width="7" height="7" rx="1.5" fill="currentColor" stroke="none" />
    </svg>
  );
}
