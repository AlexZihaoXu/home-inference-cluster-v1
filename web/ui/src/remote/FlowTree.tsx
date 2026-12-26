// The whole tree of a workflow in the panel, live: phases, what goes together or step by step, and each helper with what it does right
// now. Rows are as high as their kind says, whatever happens in them, so nothing moves but by folding, or when the script goes on.

import { MessageResponse } from "@/components/ai-elements/message";
import { useGlide } from "@/files/use-glide";
import { useStable } from "@/lib/use-stable";
import { cn } from "@/lib/utils";
import { ChevronRightIcon } from "lucide-react";
import { type CSSProperties, type KeyboardEvent, memo, type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { between, branchWords, findIn, type FlowRow, helperOf, moveIn, MUCH, type PlacedFlow, rowsOf, saidOf, type Twig, wrongOf } from "./flow";
import { BranchCount, BranchIcon, StepNumber } from "./FlowParts";
import { nowWords } from "./helpers";
import { HelperStateIcon } from "./HelperStateIcon";
import { runs } from "./running";
import { What } from "./Steps";
import type { Grown } from "./use-flow";
import { useNow } from "./use-now";
import { Mind } from "./HelperSteps";
import { helperCount, helperWords, lastingExact, size } from "./words";

/** As high as this, by what it is. */
const HIGH = { phase: 36, branch: 30, helper: 46 }, HIGH_COMPACT = { phase: 44, branch: 44, helper: 54 };
/** Deeper ones aren't further to the right. */
const DEEP = 7;

interface TreeProps {
  f: PlacedFlow;
  grown: Grown & { tree: readonly Twig[] | null };
  off: boolean;
  compact: boolean;
  /** The helper whose steps are open, in front of the tree. */
  inside: string | null;
  onOpen: (helper: string) => void;
}

export function FlowTree({ f, grown, off, compact, inside, onOpen }: TreeProps) {
  const { tree, nodes, trouble, came, cut } = grown;
  const said = useMemo(() => saidOf(grown.items, nodes ?? []), [grown.items, nodes]);
  const over = !runs(f);
  return (
    <div className="thin-scroll flow-scroll" data-compact={compact || undefined}>
      {tree?.length ? <Tree tree={tree} f={f} much={nodes!.length > MUCH} off={off} compact={compact} inside={inside} onOpen={onOpen} />
        : <p role="status" className="px-2 py-3 text-[13px] leading-5 text-muted-foreground">{trouble ?? (came || off ? (over ? "No subagent was asked." : "No subagent was asked yet.") : <span className="remote-late flex py-1"><span className="pending-dot" aria-label="Loading" /></span>)}</p>}
      {cut && <p className="px-2 pt-2 text-[13px] leading-[18px] text-pretty text-muted-foreground">This workflow is too large to show all of it here.</p>}
      {over && said.error && f.state === "failed" && <p className="remote-in px-2 pt-4 text-[15px] leading-6 break-words whitespace-pre-wrap text-destructive">{said.error}</p>}
      {said.log.length > 0 && (
        <section aria-label="What the script said" className="px-2 pt-4 text-[13px] leading-5 text-muted-foreground">
          <h3 className="pb-0.5 text-foreground">Notes</h3>
          {said.log.map((l, i) => <p key={i} className="break-words">{l}</p>)}
        </section>
      )}
      {over && said.result && (
        <section aria-label="Result" className="remote-in remote-text px-2 pt-4">
          <h3 className="pb-1.5 text-[13px] leading-5">Result</h3>
          <MessageResponse from="end">{said.result}</MessageResponse>
        </section>
      )}
    </div>
  );
}

function Tree({ tree, f, much, off, compact, inside, onOpen }: Omit<TreeProps, "grown"> & { tree: readonly Twig[]; much: boolean }) {
  /** What the reader opened and closed. */
  const [chosen, setChosen] = useState<ReadonlyMap<string, boolean>>(new Map());
  /** What was seen at work stays open when it's over: nothing is taken from under the reader's eyes. */
  const seen = useRef(new Set<string>());
  /** With much in it, what was over when it was opened is folded, also once more comes. */
  const [folds] = useState(much);
  const rows = useMemo(() => {
    const see = (t: Twig) => { if (runs(t.n)) seen.current.add(t.id); t.kids.forEach(see); };
    tree.forEach(see);
    return rowsOf(tree, (t) => chosen.get(t.id) ?? (seen.current.has(t.id) || !(folds || much)));
  }, [tree, chosen, folds, much]);
  const high = compact ? HIGH_COMPACT : HIGH;
  const shape = rows.map((r) => `${r.id} ${r.twig.n.kind}`).join("\n");
  const [order, tops] = useMemo(() => {
    const tops = [0];
    for (const r of rows) tops.push(tops.at(-1)! + (r.twig.n.kind === "phase" ? high.phase : r.twig.n.kind === "helper" ? high.helper : high.branch));
    return [rows.map((r) => r.id).join("\n"), tops];
  }, [shape, high]); // eslint-disable-line react-hooks/exhaustive-deps
  const area = useGlide(order, tops);
  const [from, to] = useInSight(area, tops);
  const now = useNow(runs(f) ? 1000 : 20_000);

  /** Where one was last. `goes`: the focus is still on its way there. */
  const last = useRef<{ id: string; goes: boolean } | null>(null);
  const [, draw] = useState(0);
  const setLast = (id: string, goes: boolean) => {
    last.current = { id, goes };
    draw((n) => n + 1);
  };
  const at = rows.some((r) => r.id === last.current?.id) ? last.current!.id : (rows[0]?.id ?? null);
  useLayoutEffect(() => {
    if (!last.current?.goes) return;
    const el = area.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(last.current.id)}"]`);
    if (!el) return;
    last.current.goes = false;
    el.focus({ preventScroll: true });
    el.scrollIntoView({ block: "nearest" });
  });

  // Back from a helper one is at its row, also when it was opened from the conversation.
  const was = useRef(inside);
  useEffect(() => {
    const id = was.current;
    was.current = inside;
    const found = !inside && id ? findIn(tree, id) : null;
    if (!found) return;
    if (found.above.some((t) => !rows.some((r) => r.id === t.id && r.open))) setChosen((c) => new Map([...c, ...found.above.map((t) => [t.id, true] as const)]));
    setLast(found.twig.id, true);
  }, [inside]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = (r: FlowRow) => r.open !== null && setChosen((c) => new Map(c).set(r.id, !r.open));
  const press = useStable((id: string) => {
    const r = rows.find((r) => r.id === id);
    if (!r) return;
    setLast(id, false);
    if (r.open !== null) toggle(r);
    else if (r.twig.n.helper) onOpen(r.twig.n.helper);
  });
  const key = (e: KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey || at === null) return;
    if (e.key === "Enter" || e.key === " ") return e.preventDefault(), press(at);
    const m = moveIn(rows, at, e.key);
    if (m || ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) e.preventDefault();
    if (m && "toggle" in m) toggle(rows.find((r) => r.id === m.toggle)!);
    else if (m) setLast(m.to, true);
  };

  // The one with the focus stays, also out of sight.
  const focus = rows.findIndex((r) => r.id === at);
  const drawn = [...(focus >= 0 && focus < from ? [focus] : []), ...Array.from({ length: to - from }, (_, i) => from + i), ...(focus >= to ? [focus] : [])];
  let next = 0;
  const gap = (until: number) => {
    const height = tops[until]! - tops[next]!;
    next = until + 1;
    return height > 0 && <div key={`gap ${until}`} role="none" style={{ height }} />;
  };
  return (
    <div ref={area} role="tree" aria-label={`Steps of ${f.task}`} className="flow-tree" data-still={off || !runs(f) || undefined} onKeyDown={key}>
      {drawn.flatMap((i) => {
        const r = rows[i]!;
        const before = gap(i);
        const row = <Row key={r.id} r={r} height={tops[i + 1]! - tops[i]!} tab={i === focus} still={off} now={r.twig.n.state === "running" && r.open === null && !off ? now : 0} onPress={press} />;
        return before ? [before, row] : [row];
      })}
      {gap(rows.length)}
    </div>
  );
}

const Row = memo(function Row({ r, height, tab, still, now, onPress }: { r: FlowRow; height: number; tab: boolean; still: boolean; now: number; onPress: (id: string) => void }) {
  const { twig: t, open } = r, { n } = t;
  const helper = n.kind === "helper";
  const works = n.state === "running" || n.state === "stopping";
  const depth = Math.min(r.depth, DEEP);
  const label = [t.step && !t.of && `Step ${t.step}: ${r.name}`, !t.step && r.name, t.of && `${r.name}, step ${t.step} of ${t.of}`, helper ? helperWords(helperOf(n), now || n.began + n.ms) : [n.state === "done" ? "finished" : n.state, branchWords(t), wrongOf(t)].filter(Boolean).join(", ")].filter(Boolean).join(", ");
  return (
    <div
      role="treeitem" aria-level={r.depth + 1} aria-setsize={r.of} aria-posinset={r.at} aria-expanded={open ?? undefined} aria-selected={false} aria-label={label} tabIndex={tab ? 0 : -1}
      data-key={r.id} data-kind={n.kind} data-opens={open !== null || !!n.helper || undefined} title={n.error ? `${r.name}\n${n.error}` : r.name} className="flow-row" style={{ "--depth": depth, height } as CSSProperties} onClick={() => onPress(r.id)}
    >
      {depth > 0 && <span className="flow-guides" aria-hidden />}
      {open !== null ? <ChevronRightIcon className={cn("flow-chevron fold-chevron", open && "rotate-90")} aria-hidden /> : <span className="flow-chevron" />}
      {helper ? <HelperStateIcon h={n} still={still} className="size-4" /> : <BranchIcon t={t} still={still} className="size-4" />}
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-baseline gap-1.5">
          <StepNumber t={t} />
          <span className={cn("flow-name", works && "text-foreground")}>{r.name}</span>
          {helper && <Mind h={n} className="pl-1 text-inherit" />}
          {!helper && <BranchCount t={t} className="ml-auto pl-2 text-[13px]" />}
          {helper && n.state !== "waiting" && <span className="ml-auto shrink-0 pl-2 text-[13px] tabular-nums">{lastingExact(now ? now - n.began : n.ms)}</span>}
        </span>
        {helper && <Does n={n} />}
      </span>
    </div>
  );
});

/** Below its name: what it does, or how it went, and how much that was. */
function Does({ n }: { n: Twig["n"] }) {
  const { verb, what } = nowWords(n);
  const words = n.state === "done" ? "Finished" : n.state === "stopped" ? "Stopped" : n.state === "failed" ? (n.error ?? "Failed") : null;
  return (
    <span className="flex min-w-0 items-baseline gap-1.5 text-[13px] leading-[18px] tabular-nums">
      {words ? <span className="min-w-0 truncate">{words}</span> : (
        <>
          <span className="shrink-0">{what ? `${verb}:` : verb}</span>
          {what && n.now && <What item={{ kind: "tool", id: "", at: 0, state: "running", tool: n.now.tool, what }} />}
        </>
      )}
      <span className="ml-auto shrink-0 pl-2">{[n.steps ? helperCount({ steps: n.steps }, null) : "", n.tokens ? `${size(n.tokens)} tokens` : "", n.speed ? `${n.speed} tok/s` : ""].flatMap((s, i) => (s ? [{ s, i }] : [])).map(({ s, i }, at) => <span key={i} className={i === 1 ? "flow-tokens" : undefined}>{at > 0 && ", "}{s}</span>)}</span>
    </span>
  );
}

/** With more rows than this only those in sight are drawn, and this much around them; the part that's drawn moves in steps. */
const DRAWN = 80, AROUND = 900, STEP = 450;
function useInSight(area: RefObject<HTMLElement | null>, tops: readonly number[]): readonly [number, number] {
  const count = tops.length - 1, many = count > DRAWN;
  const [part, setPart] = useState<readonly [number, number]>([0, 0]);
  // (Asked of the tree itself: what is around it isn't known to React yet when the tree is there from the beginning.)
  const box = () => area.current?.closest<HTMLElement>(".flow-scroll") ?? null;
  const read = useStable(() => {
    const el = box();
    if (!el || !area.current) return;
    const top = el.getBoundingClientRect().top - area.current.getBoundingClientRect().top;
    const from = Math.floor(top / STEP) * STEP, to = Math.ceil((top + el.clientHeight) / STEP) * STEP;
    if (from !== part[0] || to !== part[1]) setPart([from, to]);
  });
  useLayoutEffect(() => {
    const el = box();
    if (!many || !el) return;
    read();
    // At once, or a long way would show nothing for a moment.
    const now = () => flushSync(read);
    el.addEventListener("scroll", now);
    const size = new ResizeObserver(read);
    size.observe(el);
    return () => {
      el.removeEventListener("scroll", now);
      size.disconnect();
    };
  }, [many, read]); // eslint-disable-line react-hooks/exhaustive-deps
  return many ? between(tops, part[0] - AROUND, (part[1] || STEP) + AROUND) : [0, count];
}
