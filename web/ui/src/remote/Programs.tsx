// What pi has running in the background, in the panel beside the session: a list of its helpers and commands, and one of them with what
// it does or writes. Only while that is open is it sent.

import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { FOLD, RowChevron } from "@/components/WebSteps";
import { Tool } from "@/files/FileView";
import { useBackCloses, useBeforeEscape } from "@/files/panel-host";
import { cn } from "@/lib/utils";
import { useApp } from "@/state";
import { ArrowLeftIcon, CheckIcon, ChevronRightIcon, CircleStopIcon, ClockAlertIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { remote } from "./calls";
import { panelTitle } from "./helpers";
import { HelperStateIcon } from "./HelperStateIcon";
import { HelperView } from "./HelperView";
import { Output } from "./Output";
import { showOne } from "./panel";
import { ended, isHelper, runs } from "./running";
import type { Entry, Placed } from "./types";
import { useNow } from "./use-now";
import { useOutput } from "./use-output";
import { type Detail, helperWords, programWords } from "./words";

/** A terminal, whose cursor blinks while something runs in it (the drawing is Lucide's). */
export function RunsIcon({ on, className }: { on?: boolean; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      <path d="m4 17 6-6-6-6" />
      <path d="M12 19h8" className={on ? "remote-cursor" : undefined} />
    </svg>
  );
}

export function StateIcon({ p, still, className }: { p: Entry; still: boolean; className?: string }) {
  const cls = cn("size-4", className);
  if (isHelper(p)) return <HelperStateIcon h={p} still={still} className={cls} />;
  const icon = runs(p) ? <RunsIcon on={p.state === "running" && !still} className={cls} />
    : p.state === "done" ? <CheckIcon className={cls} aria-hidden />
    : p.state === "stopped" ? <CircleStopIcon className={cls} aria-hidden />
    : p.state === "time" ? <ClockAlertIcon className={cn(cls, "text-destructive")} aria-hidden />
    : <TriangleAlertIcon className={cn(cls, "text-destructive")} aria-hidden />;
  return <span key={runs(p) ? "runs" : p.state} className="remote-turns shrink-0">{icon}</span>;
}

/** A command's first line, or what a helper was asked. */
export const firstLine = (p: Entry) => (isHelper(p) ? `${p.name ? `${p.name}: ` : ""}${p.task}` : p.command.trimStart().split("\n")[0]!);
export const wordsOf = (p: Entry, now: number, detail?: Detail) => (isHelper(p) ? helperWords(p, now, detail) : programWords(p, now));
const whole = (p: Entry) => (isHelper(p) ? p.task : p.command);

interface PanelProps { id: string; list: readonly Entry[]; /** The one that is open. */ shown: string | null; /** It was opened from the conversation: there is no list to go back to on a phone. */ direct: boolean; /** Nothing can be asked of pi just now. */ off: boolean; compact: boolean; onClose: () => void }
export function ProgramsPanel({ id, list, shown, direct, off, compact, onClose }: PanelProps) {
  /** Whether those that have ended are unfolded; null: nobody chose yet. Kept here, for the way back from one of them. */
  const [over, setOver] = useState<boolean | null>(null);
  const now = useNow(list.some(runs) ? 1000 : 20_000);
  // One that isn't in the list any more has nothing to show.
  const one = list.find((p) => p.id === shown);
  const back = compact || one;
  const toList = !!one && !(compact && direct);
  useBackCloses(compact && toList, () => showOne(null), 1);
  useBeforeEscape(compact, () => toList && (showOne(null), true));
  return (
    <div className="file-view" data-compact={compact || undefined}>
      <header className="file-head">
        {back && <Tool label="Back" big={compact} onClick={toList ? () => showOne(null) : onClose}><ArrowLeftIcon className={compact ? "size-5" : "size-[18px]"} /></Tool>}
        <div className={cn("file-name", one && "remote-in")} key={one?.id ?? ""}>
          <h2 className={cn("file-name-title", one && !isHelper(one) && "font-mono !text-[13px] !font-normal")} title={one && whole(one)}>{one ? firstLine(one) : panelTitle(list.some(isHelper), list.some((p) => !isHelper(p)))}</h2>
        </div>
        {!compact && <Tool label="Close" onClick={onClose}><XIcon className="size-[18px]" /></Tool>}
      </header>
      {one ? <One key={one.id} id={id} p={one} now={now} off={off} /> : <List id={id} list={list} now={now} off={off} unfolded={over} onUnfold={setOver} onOpen={showOne} />}
    </div>
  );
}

// ---- the list ----

/** One that ends stays where it is for a moment, to see how it went, and then goes to the others that have ended. */
const STAYS_MS = 2000, FOLDS_MS = 220;
export function useLeaving(list: readonly Entry[]) {
  const ran = useRef(new Set(list.filter(runs).map((p) => p.id)));
  const [left, setLeft] = useState<Record<string, "stays" | "folds">>({});
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const later = (ms: number, f: () => void) => void timers.current.add(setTimeout(f, ms));
    for (const p of list) {
      if (runs(p)) ran.current.add(p.id);
      else if (ran.current.delete(p.id)) {
        setLeft((l) => ({ ...l, [p.id]: "stays" }));
        later(STAYS_MS, () => setLeft((l) => ({ ...l, [p.id]: "folds" })));
        later(STAYS_MS + FOLDS_MS, () => setLeft(({ [p.id]: _, ...l }) => l));
      }
    }
  }, [list]);
  useEffect(() => {
    const all = timers.current;
    return () => all.forEach(clearTimeout);
  }, []);
  return { above: (p: Entry) => runs(p) || ran.current.has(p.id) || p.id in left, folds: (p: Entry) => left[p.id] === "folds" };
}

function List({ id, list, now, off, unfolded, onUnfold, onOpen }: { id: string; list: readonly Entry[]; now: number; off: boolean; unfolded: boolean | null; onUnfold: (open: boolean) => void; onOpen: (program: string) => void }) {
  const { above, folds } = useLeaving(list);
  const newest = [...list].reverse();
  const [top, over] = [newest.filter(above), newest.filter((p) => !above(p))];
  /** Those that were there when it was opened just stand there. */
  const first = useRef(new Set(list.map((p) => p.id)));
  const seen = useRef(new Set(over.map((p) => p.id)));
  const row = (p: Entry) => <Row key={p.id} id={id} p={p} now={now} off={off} onOpen={() => onOpen(p.id)} />;
  return (
    <div className="thin-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] [scrollbar-gutter:stable]">
      <ul>
        {top.map((p) => <Fold key={p.id} folds={folds(p)} fresh={!first.current.has(p.id)}>{row(p)}</Fold>)}
      </ul>
      {over.length > 0 && (
        <Collapsible open={unfolded ?? !top.length} onOpenChange={onUnfold} className="remote-in">
          <CollapsibleTrigger className="group/row flex h-9 w-full items-center gap-1.5 rounded-lg px-2.5 text-left text-[13px] text-muted-foreground tabular-nums transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset">
            <span>
              {ended(over).map(({ words, bad }, i) => (
                <span key={words}>{i > 0 && ", "}<span className={bad ? "text-destructive" : undefined}>{words}</span></span>
              ))}
            </span>
            <RowChevron />
          </CollapsibleTrigger>
          <CollapsibleContent className={FOLD}>
            <ul>{over.map((p) => <Fold key={p.id} fresh={!seen.current.has(p.id)}>{row(p)}</Fold>)}</ul>
          </CollapsibleContent>
        </Collapsible>
      )}
    </div>
  );
}

const Fold = ({ folds, fresh, children }: { folds?: boolean; fresh: boolean; children: ReactNode }) => <li className="remote-fold" data-folds={folds || undefined} data-fresh={fresh || undefined}><div>{children}</div></li>;

function Row({ id, p, now, off, onOpen }: { id: string; p: Entry; now: number; off: boolean; onOpen: () => void }) {
  return (
    <div className="flex items-center gap-1 rounded-lg pr-1 transition-colors has-[>button:first-child:hover]:bg-muted/60">
      <button type="button" onClick={onOpen} title={whole(p)} className="group/row flex min-w-0 flex-1 items-center gap-3 rounded-lg py-2 pl-2.5 text-left text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset">
        <StateIcon p={p} still={off} />
        <span className="min-w-0 flex-1">
          <span className={cn("block truncate leading-5", isHelper(p) ? "text-[14px]" : "font-mono text-[13px]", runs(p) && "text-foreground")}>{firstLine(p)}</span>
          <span className="block truncate text-[13px] leading-[18px] tabular-nums">{wordsOf(p, now)}</span>
        </span>
        {!runs(p) && <ChevronRightIcon className="mr-2 size-3.5 shrink-0" aria-hidden />}
      </button>
      {runs(p) && <Stop id={id} p={p} off={off} />}
    </div>
  );
}

// ---- one of them ----

function One({ id, p, now, off }: { id: string; p: Entry; now: number; off: boolean }) {
  return (
    <div className="remote-in flex min-h-0 flex-1 flex-col">
      <div className="flex h-11 shrink-0 items-center gap-2.5 border-b pr-2 pl-[18px] text-[13px] text-muted-foreground tabular-nums">
        <StateIcon p={p} still={off} />
        <span role="status" className="min-w-0 flex-1 truncate">{wordsOf(p, now, "all")}</span>
        {runs(p) && <Stop id={id} p={p} off={off} />}
      </div>
      <div className="min-h-0 flex-1">{isHelper(p) ? <HelperView id={id} h={p} off={off} /> : <Writes id={id} p={p} off={off} />}</div>
    </div>
  );
}

function Writes({ id, p, off }: { id: string; p: Placed; off: boolean }) {
  const { text, cut, trouble } = useOutput(id, p.id, !off);
  // What the title can't show is above the output.
  const long = firstLine(p).length < p.command.trim().length || firstLine(p).length > 40;
  if (trouble) return <p role="alert" className="px-[18px] py-3 text-[13px] leading-5 text-muted-foreground">{trouble}</p>;
  if (text === null) return <p className="remote-late flex px-[18px] py-4" role="status" aria-label="Loading"><span className="pending-dot" aria-hidden /></p>;
  return <Output text={text} cut={cut} live fill command={long ? p.command : undefined} empty={runs(p) ? "It has written nothing yet." : "Nothing was written."} />;
}

/** So long the second press counts. */
const SURE_MS = 4000;
/** Pressed twice, as in pi's /ps: it's beside what one touches to open the row. */
export function Stop({ id, p, off, small }: { id: string; p: Entry; off: boolean; small?: boolean }) {
  const { notify } = useApp();
  const [sure, setSure] = useState(false);
  useEffect(() => {
    if (!sure) return;
    const t = setTimeout(() => setSure(false), SURE_MS);
    return () => clearTimeout(t);
  }, [sure]);
  const press = () => {
    if (sure) (isHelper(p) ? remote.endHelper : remote.end)(id, p.id).catch((err: Error) => notify(err.message));
    setSure(!sure);
  };
  return (
    <Button variant="ghost" size="sm" disabled={off || p.state === "stopping"} onClick={press} onBlur={() => setSure(false)} className={cn("shrink-0 rounded-full text-[13px]", small ? "h-7 px-2" : "h-8 px-3", sure ? "text-destructive hover:text-destructive" : "text-muted-foreground hover:text-foreground")}>
      {/* As wide as the longer word all the time. */}
      <span className="grid">
        <span className={cn("col-start-1 row-start-1", sure && "invisible")}>Stop</span>
        <span className={cn("col-start-1 row-start-1", !sure && "invisible")}>Stop it?</span>
      </span>
    </Button>
  );
}
