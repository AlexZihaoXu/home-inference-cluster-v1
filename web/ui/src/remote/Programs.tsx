// What pi has running in the background, in the panel beside the session: a list of its helpers, commands, monitors and scheduled jobs, and one of them with what
// it does or writes. Only while that is open is it sent.

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { FOLD, RowChevron } from "@/components/WebSteps";
import { Tool } from "@/files/FileView";
import { FolderPage } from "@/files/browser/Folder";
import { type Page, Pages } from "@/files/browser/Pages";
import { useBackCloses, useBeforeEscape } from "@/files/panel-host";
import { cn } from "@/lib/utils";
import { ArrowLeftIcon, CheckIcon, ChevronRightIcon, CircleStopIcon, ClockAlertIcon, EyeIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { remote } from "./calls";
import { findIn, flowWords, helperOf, isFlow, type PlacedFlow } from "./flow";
import { FlowStateIcon } from "./FlowParts";
import { FlowTree } from "./FlowTree";
import { ACTIVITIES, type Tells } from "./helpers";
import { HelperStateIcon } from "./HelperStateIcon";
import { HelperView } from "./HelperView";
import { JobRow } from "./JobRow";
import { Output } from "./Output";
import { showHelper, showOne } from "./panel";
import { ended, isHelper, isReady, kindOf, runs } from "./running";
import { TellBox } from "./TellBox";
import { Twice } from "./Twice";
import type { Entry, Placed, PlacedHelper, PlacedJob } from "./types";
import { useFlow } from "./use-flow";
import { useGoing, useLeaving } from "./use-leaving";
import { useNow } from "./use-now";
import { useOutput } from "./use-output";
import { type Detail, helperWords, lasting, programWords, size } from "./words";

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
  if (isHelper(p) && isFlow(p)) return <FlowStateIcon state={p.state} still={still} className={cls} />;
  if (isHelper(p)) return <HelperStateIcon h={p} still={still} className={cls} />;
  const icon = runs(p) && p.monitor ? <EyeIcon className={cls} aria-hidden />
    : runs(p) ? <RunsIcon on={p.state === "running" && !still} className={cls} />
    : p.state === "done" ? <CheckIcon className={cls} aria-hidden />
    : p.state === "stopped" ? <CircleStopIcon className={cls} aria-hidden />
    : p.state === "time" ? <ClockAlertIcon className={cn(cls, "text-destructive")} aria-hidden />
    : <TriangleAlertIcon className={cn(cls, "text-destructive")} aria-hidden />;
  return <span key={runs(p) ? "runs" : p.state} className="remote-turns shrink-0">{icon}</span>;
}

/** A command as it was typed. Of a monitor on another one: `"error|failed": npm run dev`. */
const typed = (p: Placed) => (p.monitor ? p.command.replace(/^monitor (?=")/, "") : p.command);
/** A command's first line, or what a helper was asked. */
export const firstLine = (p: Entry) => (isHelper(p) ? `${p.name ? `${p.name}: ` : ""}${p.task}` : typed(p).trimStart().split("\n")[0]!);
export const wordsOf = (p: Entry, now: number, detail?: Detail) => {
  if (!isHelper(p)) return programWords(p, now);
  // (In the strip a line has little room.)
  if (isFlow(p) && detail === "state") return runs(p) ? lasting(now - p.began) : helperWords(p, now, detail);
  return isFlow(p) ? flowWords(p, now, detail === "all" ? size : undefined) : helperWords(p, now, detail);
};
export const whole = (p: Entry) => (isHelper(p) ? p.task : typed(p));

/** So long before a job's next run the seconds are counted. */
const SOON_MS = 80_000;
interface PanelProps { id: string; list: readonly Entry[]; jobs: readonly PlacedJob[]; /** All of them, also those of workflows. */ helpers: readonly PlacedHelper[] | null; /** The helper of the open workflow whose steps are open. */ inside: string | null; /** The one that is open. */ shown: string | null; /** It was opened from the conversation: there is no list to go back to on a phone. */ direct: boolean; tells: Tells; /** Nothing can be asked of pi just now. */ off: boolean; compact: boolean; phone: boolean; onClose: () => void }
export function ProgramsPanel({ id, list, jobs, helpers, shown, inside, direct, tells, off, compact, phone, onClose }: PanelProps) {
  /** Whether those that have ended are unfolded; null: nobody chose yet. Kept here, for the way back from one of them. */
  const [over, setOver] = useState<boolean | null>(null);
  const now = useNow(list.some(runs) || jobs.some((j) => j.nextAt !== undefined && j.nextAt - Date.now() < SOON_MS) ? 1000 : 20_000);
  // One that isn't in the list any more has nothing to show.
  const one = list.find((p) => p.id === shown);
  const flow = one && isHelper(one) && isFlow(one) ? one : null;
  const grown = useFlow(id, flow?.id ?? null, !off);
  // The list only has the newest helpers, and the tree all of them.
  const within = useMemo(() => {
    if (!flow || !inside) return null;
    const n = grown.tree && findIn(grown.tree, inside)?.twig.n;
    return n ? helperOf(n) : (helpers?.find((h) => h.id === inside) ?? null);
  }, [flow, inside, grown.tree, helpers]);
  const back = compact || one;
  const toList = !!one && !(compact && direct);
  useBackCloses(compact && !phone && toList, () => showOne(null), 1);
  useBackCloses(compact && !phone && !!within, () => showHelper(null), 2);
  useBeforeEscape(compact && !phone, () => (within ? (showHelper(null), true) : toList && (showOne(null), true)));
  /** With its bar on top. */
  const sheet = (title: Entry | null, onBack: () => void, children: ReactNode) => (
    <div className="file-view" data-compact={compact || undefined}>
      <header className="file-head">
        {back && <Tool label="Back" big={compact} onClick={onBack}><ArrowLeftIcon className={compact ? "size-5" : "size-[18px]"} /></Tool>}
        <div className={cn("file-name", title && !phone && "remote-in")} key={title?.id ?? ""}>
          <h2 className={cn("file-name-title", title && !isHelper(title) && "font-mono !text-13 !font-normal")} title={title ? whole(title) : undefined}>{title ? firstLine(title) : ACTIVITIES}</h2>
        </div>
        {!compact && <Tool label="Close" onClick={onClose}><XIcon className="size-[18px]" /></Tool>}
      </header>
      {children}
    </div>
  );
  const all = <List id={id} all={list} jobs={jobs} now={now} off={off} unfolded={over} onUnfold={setOver} onOpen={showOne} bare={phone} />;
  const other = one && !flow && <One key={one.id} id={id} p={one} now={now} tells={tells} off={off} />;
  // On a phone each is a page over the one it was opened from.
  if (phone) {
    const pages: Page[] = [];
    if (!one || toList) pages.push({ key: "all", label: ACTIVITIES, show: () => showOne(null), node: <FolderPage title={ACTIVITIES} place={`${id}\nactivities`} ready onBack={onClose}>{all}</FolderPage> });
    if (one) pages.push({ key: one.id, label: firstLine(one), full: true, show: () => (one.id === shown ? showHelper(null) : showOne(one.id)), node: sheet(one, toList ? () => showOne(null) : onClose, flow ? <FlowSteps id={id} f={flow} grown={grown} now={now} off={off} compact inside={within?.id ?? null} /> : other) });
    if (one && within) pages.push({ key: within.id, label: firstLine(within), full: true, show: () => showHelper(within.id), node: sheet(within, () => showHelper(null), <FlowHelper id={id} h={within} now={now} tells={tells} off={off} />) });
    return <Pages pages={pages} />;
  }
  return sheet(within ?? one ?? null, within ? () => showHelper(null) : toList ? () => showOne(null) : onClose, flow ? <FlowOne key={flow.id} id={id} f={flow} grown={grown} within={within} now={now} tells={tells} off={off} compact={compact} /> : (other || all));
}

// ---- the list ----

function List({ id, all, jobs, now, off, unfolded, onUnfold, onOpen, bare }: { id: string; all: readonly Entry[]; jobs: readonly PlacedJob[]; now: number; off: boolean; unfolded: boolean | null; onUnfold: (open: boolean) => void; onOpen: (program: string) => void; /** What it is in scrolls. */ bare: boolean }) {
  /** A helper that is at work on a job is that job's row. */
  const list = useMemo(() => {
    const busy = new Set(jobs.map((j) => (j.state === "running" ? j.helper : undefined)));
    return all.filter((p) => !(busy.has(p.id) && runs(p)));
  }, [all, jobs]);
  const { above, folds } = useLeaving(list);
  const planned = useGoing(jobs).reverse().sort((a, b) => Number(a.it.state === "over") - Number(b.it.state === "over"));
  const newest = [...list].reverse();
  const [top, over] = [newest.filter(above), newest.filter((p) => !above(p))];
  const groups = ([["Subagents", "subagent"], ["Workflows", "workflow"], ["Commands", "command"], ["Monitors", "monitor"]] as const).map(([name, kind]) => ({ name, list: top.filter((p) => kindOf(p) === kind).sort((a, b) => Number(isReady(a)) - Number(isReady(b))) })).filter((g) => g.list.length > 0);
  /** Those that were there when it was opened just stand there. */
  const first = useRef(new Set([...list, ...jobs].map((p) => p.id)));
  const seen = useRef(new Set(over.map((p) => p.id)));
  const row = (p: Entry) => <Row key={p.id} id={id} p={p} now={now} off={off} onOpen={() => onOpen(p.id)} />;
  return (
    <div className={bare ? "-mx-2" : "thin-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pt-2 pb-[max(0.5rem,var(--home))] [scrollbar-gutter:stable]"}>
      {groups.map((g) => (
        <Group key={g.name} name={g.name}>
          {g.list.map((p) => <Fold key={p.id} folds={folds(p)} fresh={!first.current.has(p.id)}>{row(p)}</Fold>)}
        </Group>
      ))}
      {planned.length > 0 && (
        <Group name="Scheduled jobs">
          {planned.map(({ it: j, goes }) => {
            const h = j.state === "running" ? all.find((p) => p.id === j.helper) : undefined;
            return <Fold key={j.id} folds={goes} fresh={!first.current.has(j.id)}><JobRow id={id} j={j} h={h && isHelper(h) ? h : null} now={now} off={off || goes} onOpen={onOpen} /></Fold>;
          })}
        </Group>
      )}
      {over.length > 0 && (
        <Collapsible open={unfolded ?? !(top.length || planned.length)} onOpenChange={onUnfold} className="remote-in">
          <CollapsibleTrigger className="group/row flex h-9 w-full items-center gap-1.5 rounded-lg px-2.5 text-left text-13 text-muted-foreground tabular-nums transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset">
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

const Group = ({ name, children }: { name: string; children: ReactNode }) => (
  <section aria-label={name}>
    <h3 className="remote-in px-2.5 pt-2 pb-1.5 text-13 leading-l18 text-muted-foreground">{name}</h3>
    <ul>{children}</ul>
  </section>
);

const Fold = ({ folds, fresh, children }: { folds?: boolean; fresh: boolean; children: ReactNode }) => <li className="remote-fold" data-folds={folds || undefined} data-fresh={fresh || undefined}><div>{children}</div></li>;

function Row({ id, p, now, off, onOpen }: { id: string; p: Entry; now: number; off: boolean; onOpen: () => void }) {
  const here = runs(p) || isReady(p);
  return (
    <div className="flex items-center gap-1 rounded-lg pr-1 transition-colors has-[>button:first-child:hover]:bg-muted/60">
      <button type="button" onClick={onOpen} title={whole(p)} className="group/row flex min-w-0 flex-1 items-center gap-3 rounded-lg py-2 pl-2.5 text-left text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset">
        <StateIcon p={p} still={off} />
        <span className="min-w-0 flex-1">
          <span className={cn("block truncate leading-5", isHelper(p) ? "text-14" : "font-mono text-13", here && "text-foreground")}>{firstLine(p)}</span>
          <span className="block truncate text-13 leading-l18 tabular-nums">{wordsOf(p, now)}</span>
        </span>
        {!here && <ChevronRightIcon className="mr-2 size-3.5 shrink-0" aria-hidden />}
      </button>
      {here && <Stop id={id} p={p} off={off} />}
    </div>
  );
}

// ---- one of them ----

/** `short`: without what it read and wrote. */
const Bar = ({ id, p, now, off, short }: { id: string; p: Entry; now: number; off: boolean; short?: boolean }) => (
  <div className="flex h-11 shrink-0 items-center gap-2.5 border-b pr-2 pl-[18px] text-13 text-muted-foreground tabular-nums">
    <StateIcon p={p} still={off} />
    <span role="status" className="min-w-0 flex-1 truncate">{wordsOf(p, now, short ? undefined : "all")}</span>
    {(runs(p) || isReady(p)) && <Stop id={id} p={p} off={off} />}
  </div>
);

/** So long a helper slides away. */
const LEAVES_MS = 240;
/** A workflow: its tree, and one of its helpers in front of it. The tree stays as it is meanwhile. */
function FlowOne({ id, f, grown, within, now, tells, off, compact }: { id: string; f: PlacedFlow; grown: ReturnType<typeof useFlow>; within: PlacedHelper | null; now: number; tells: Tells; off: boolean; compact: boolean }) {
  const [kept, setKept] = useState(within);
  if (within && within !== kept) setKept(within);
  const there = !!within;
  useEffect(() => {
    if (there) return;
    const t = setTimeout(() => setKept(null), LEAVES_MS);
    return () => clearTimeout(t);
  }, [there]);
  const h = within ?? kept;
  return (
    <div className="flow-panes remote-in" data-front={there || undefined} data-compact={compact || undefined}>
      <div className="flow-pane" inert={there}><FlowSteps id={id} f={f} grown={grown} now={now} off={off} compact={compact} inside={within?.id ?? null} /></div>
      <div className="flow-pane flow-front" inert={!there}>{h && <FlowHelper id={id} h={h} now={now} tells={tells} off={off} />}</div>
    </div>
  );
}
/** `inside`: the helper that is open. */
function FlowSteps({ id, f, grown, now, off, compact, inside }: { id: string; f: PlacedFlow; grown: ReturnType<typeof useFlow>; now: number; off: boolean; compact: boolean; inside: string | null }) {
  // One from before there were trees: its steps are all there is.
  const plain = grown.came && !grown.nodes && !grown.trouble;
  return (
    <>
      <Bar id={id} p={f} now={now} off={off} short={compact} />
      <div className="min-h-0 flex-1">{plain ? <HelperView id={id} h={f} tells={null} off={off} /> : <FlowTree f={f} grown={grown} off={off} compact={compact} inside={inside} onOpen={showHelper} />}</div>
    </>
  );
}
const FlowHelper = ({ id, h, now, tells, off }: { id: string; h: PlacedHelper; now: number; tells: Tells; off: boolean }) => (
  <>
    <Bar key={h.id} id={id} p={h} now={now} off={off} />
    <div className="min-h-0 flex-1"><HelperView key={h.id} id={id} h={h} tells={tells} off={off} /></div>
    {tells && <TellBox key={`tell ${h.id}`} id={id} h={h} tells={tells} off={off} />}
  </>
);

function One({ id, p, now, tells, off }: { id: string; p: Entry; now: number; tells: Tells; off: boolean }) {
  return (
    <div className="remote-in flex min-h-0 flex-1 flex-col">
      <Bar id={id} p={p} now={now} off={off} />
      <div className="min-h-0 flex-1">{isHelper(p) ? <HelperView id={id} h={p} tells={tells} off={off} /> : <Writes id={id} p={p} off={off} />}</div>
      {tells && isHelper(p) && !isFlow(p) && <TellBox id={id} h={p} tells={tells} off={off} />}
    </div>
  );
}

function Writes({ id, p, off }: { id: string; p: Placed; off: boolean }) {
  const { text, cut, trouble } = useOutput(id, p.id, !off);
  // What the title can't show is above the output. (That of a monitor on another command says it itself.)
  const long = typed(p) === p.command && (firstLine(p).length < p.command.trim().length || firstLine(p).length > 40);
  if (trouble) return <p role="alert" className="px-[18px] py-3 text-13 leading-5 text-muted-foreground">{trouble}</p>;
  if (text === null) return <p className="remote-late flex px-[18px] py-4" role="status" aria-label="Loading"><span className="pending-dot" aria-hidden /></p>;
  return <Output text={text} cut={cut} live fill command={long ? p.command : undefined} empty={runs(p) ? "It has written nothing yet." : "Nothing was written."} />;
}

export function Stop({ id, p, off, small }: { id: string; p: Entry; off: boolean; small?: boolean }) {
  return <Twice word={isReady(p) ? "End" : "Stop"} off={off || p.state === "stopping"} small={small} does={() => (isHelper(p) ? remote.endHelper : remote.end)(id, p.id)} />;
}
