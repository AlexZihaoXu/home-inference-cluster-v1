// Settings, "Requests" (admins only): every request to a model, the newest first, with who sent it, through what, how much of
// the prompt was still known, and how long it took. The address has the period and the filters. Numbers only: what was
// asked or answered isn't here, and no chat can be reached from here.

import { MENU_ITEM } from "@/components/ChatMenu";
import { ScanTextIcon } from "@/components/icons/ScanTextIcon";
import { Flow } from "@/components/InOut";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { ModelRequest, RequestPage } from "@/lib/api";
import { duration } from "@/lib/stats";
import { separatorDay, timeLabel } from "@/lib/time";
import { cn } from "@/lib/utils";
import { Head } from "@/settings/parts";
import { ArrowUpIcon, CheckIcon, ChevronDownIcon, DatabaseIcon, HardDriveIcon, KeyRoundIcon, MemoryStickIcon, XIcon, type LucideIcon } from "lucide-react";
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { nameOf } from "./categories";
import { still } from "@/files/use-glide";
import { Failed } from "./Failed";
import { exact, percent, short } from "./format";
import { PeriodPicker } from "./PeriodPicker";
import { arrived, mostly, type Part, PARTS, partsOf, speedOf, spoken, state, timesOf, why } from "./request-list";
import { usePeriod } from "./use-period";
import { useRequests } from "./use-requests";
import "./requests.css";

const ICONS: Record<Part, LucideIcon | typeof ScanTextIcon> = { memory: MemoryStickIcon, disk: HardDriveIcon, new: ScanTextIcon, cached: DatabaseIcon };
/** Shorter waits aren't worth a word in the list; the details have them. */
const A_WAIT_MS = 100;
const FILTERS = ["person", "via", "cache", "outcome", "node"] as const;

/** What scrolls: only the rows, or on a phone the whole page (requests.css). */
function scrollerOf(inside: HTMLElement | null): HTMLElement | null {
  const rows = inside?.closest<HTMLElement>(".req-body");
  return rows && getComputedStyle(rows).overflowY === "auto" ? rows : (inside?.closest<HTMLElement>("[data-settings-scroll]") ?? null);
}

export function Requests() {
  const { period, setPeriod, asked, query, change } = usePeriod();
  const body = useRef<HTMLDivElement>(null);
  /** The rows whose details are open. */
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set());
  // At the top new ones come in by themselves. Whoever scrolled down or opened details reads: then nothing moves.
  const calm = () => (scrollerOf(body.current)?.scrollTop ?? 0) < 24 && open.size === 0;
  const filters = new URLSearchParams(FILTERS.flatMap((f) => (query.get(f) ? [[f, query.get(f)!]] : []))).toString();
  const what = filters ? `${asked}&${filters}` : asked;
  const { list, stale, error, retry, showHeld, loadOlder, older } = useRequests(what, calm);
  useEffect(() => {
    setOpen(new Set());
    const rows = scrollerOf(body.current);
    if (rows?.classList.contains("req-body")) rows.scrollTop = 0; // other requests: from the newest
  }, [what]);
  useArrivals(body, list);
  const toggle = useCallback((id: number, on: boolean) => setOpen((s) => {
    const next = new Set(s);
    on ? next.add(id) : next.delete(id);
    return next;
  }), []);

  let day = "";
  return (
    <div className="req-page">
      <div className="req-top thin-scroll">
        <Head title="Requests" action={<PeriodPicker value={period} onChange={setPeriod} />}>
          Numbers only: what people ask and get isn&apos;t shown.
        </Head>
        <Filters choices={list?.choices ?? null} query={query} change={change} />
        {error && <Failed retry={retry}>{error}</Failed>}
        {list && (
          <>
            <ul className="use-keys req-keys" aria-label="What the colors of a prompt mean">
              {(["memory", "disk", "new", ...(list.rows.some((r) => r.disk === null && r.cached > 0) ? ["cached" as const] : [])] as const).map((p) => (
                <li key={p}>
                  <i className="use-mark" data-part={p} />
                  <span className="text-foreground">{PARTS[p].name}</span>
                  {PARTS[p].about}
                </li>
              ))}
            </ul>
            {list.rows.length > 0 && (
              <div className="req-heads" aria-hidden>
                <span>Time</span>
                <span>Who</span>
                <span>Prompt</span>
                <span>Answer</span>
                <span>First token</span>
                <span>Total</span>
              </div>
            )}
          </>
        )}
      </div>
      {list && (
        <div className="req-body thin-scroll use-page animate-in duration-150 fade-in-0 motion-reduce:animate-none" data-stale={stale} aria-busy={stale}>
          <div ref={body} className="req-list">
            <div className="req-new" role="status">
              {list.held.length > 0 && (
                <Button
                  className="h-8 rounded-full pr-3.5 pl-2.5 shadow-md animate-in fade-in-0 motion-reduce:animate-none"
                  onClick={() => {
                    showHeld();
                    scrollerOf(body.current)?.scrollTo({ top: 0 });
                  }}
                >
                  <ArrowUpIcon aria-hidden />
                  {list.gap ? `More than ${list.held.length} new requests` : list.held.length === 1 ? "1 new request" : `${list.held.length} new requests`}
                </Button>
              )}
            </div>
            <ul>
              {list.rows.map((r) => {
                const its = separatorDay(r.at);
                const first = its !== day;
                day = its;
                return (
                  <Fragment key={r.id}>
                    {first && <li className="req-day"><h2>{its}</h2></li>}
                    <Line r={r} open={open.has(r.id)} onOpen={toggle} />
                  </Fragment>
                );
              })}
            </ul>
            {list.rows.length === 0 && <p className="set-note border-t py-4">{filters ? "Nothing fits these filters in this period." : "No requests in this period."}</p>}
          </div>
          {list.more && <Older key={list.rows.at(-1)?.id} state={older} load={loadOlder} />}
        </div>
      )}
    </div>
  );
}

/** More than so many at once only light up: that much sliding would be a blur. */
const SLIDE = 8;
/** New rows push the others down and are lit for a moment, so that it's plain that something came. */
function useArrivals(body: RefObject<HTMLElement | null>, list: { asked: string; rows: ModelRequest[] } | null) {
  const was = useRef<typeof list>(null);
  useLayoutEffect(() => {
    const before = was.current;
    was.current = list;
    if (!list || before?.asked !== list.asked || before.rows === list.rows) return;
    const fresh = arrived(before.rows, list.rows);
    for (const id of fresh) {
      const line = body.current?.querySelector<HTMLElement>(`[data-id="${id}"]`);
      if (!line) continue;
      if (fresh.length <= SLIDE && !still()) {
        line.style.overflowY = "clip";
        line.animate([{ height: 0, opacity: 0 }, { height: `${line.offsetHeight}px`, opacity: 1 }], { duration: 420, easing: "cubic-bezier(0.32, 0.72, 0, 1)" }).onfinish = () => (line.style.overflowY = "");
      }
      line.querySelector(".req-row")?.animate([{ backgroundColor: "color-mix(in srgb, var(--primary) 26%, transparent)", offset: 0 }], { pseudoElement: "::before", duration: 2200, easing: "cubic-bezier(0.4, 0, 0.6, 1)" });
    }
  }, [list, body]);
}

/** Loads older ones as soon as the end of the list comes near. */
function Older({ state, load }: { state: "loading" | "failed" | null; load: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const seen = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && load(), { root: scrollerOf(ref.current), rootMargin: "600px" });
    seen.observe(ref.current!);
    return () => seen.disconnect();
  }, [load]);
  return (
    <div ref={ref} className="req-older">
      {state === "failed" ? (
        <Button variant="outline" className="h-8 rounded-full px-3.5" onClick={load}>Couldn&apos;t load older ones. Try again</Button>
      ) : (
        <span>Loading older requests…</span>
      )}
    </div>
  );
}

// ---- filters ----

interface Choice { value: string; name: string; about?: string }

function Filters({ choices, query, change }: { choices: RequestPage["choices"] | null; query: URLSearchParams; change: (v: Record<string, string | undefined>) => void }) {
  const names = new Map(choices?.people.map((p) => [p.id, p.name]));
  const pick = (name: (typeof FILTERS)[number], label: string, any: string, list: Choice[]) => {
    const now = query.get(name);
    return <Pick label={label} any={any} list={list} value={now} onPick={(v) => change({ [name]: v })} />;
  };
  // Someone who hasn't sent anything can still be asked for by a link.
  const person = query.get("person");
  const people = [...(choices?.people ?? []).map((p) => ({ value: p.id, name: p.name })), ...(choices?.removed ? [{ value: "removed", name: "Removed accounts" }] : [])];
  if (choices && person && !people.some((p) => p.value === person)) people.push({ value: person, name: person === "removed" ? "Removed accounts" : "Someone without requests" });
  return (
    <div className="req-filters" role="group" aria-label="Filters">
      {pick("person", "Person", "Everyone", people)}
      {pick("via", "Through", "Anything", [
        { value: "chat", name: "Chat" },
        { value: "title", name: "Chat titles" },
        { value: "key", name: "All API keys" },
        ...(choices?.keys ?? []).map((k) => ({ value: `key:${k.id}`, name: k.name, about: k.deleted ? "Deleted" : k.person ? names.get(k.person) : undefined })),
      ])}
      {pick("cache", "Cache", "Any", (["memory", "disk", "new"] as const).map((p) => ({ value: p, name: `Mostly ${PARTS[p].name.toLowerCase()}` })))}
      {pick("outcome", "Outcome", "Any", [{ value: "running", name: "Running" }, { value: "done", name: "Done" }, { value: "stopped", name: "Stopped" }, { value: "failed", name: "Failed" }])}
      {((choices?.nodes.length ?? 0) > 1 || query.has("node")) && pick("node", "Node", "Any", (choices?.nodes ?? []).map((n) => ({ value: n.id, name: n.name })))}
      {FILTERS.some((f) => query.has(f)) && (
        <button type="button" className="req-clear" onClick={() => change(Object.fromEntries(FILTERS.map((f) => [f, undefined])))}>
          <XIcon aria-hidden />
          Clear
        </button>
      )}
    </div>
  );
}

function Pick({ label, any, list, value, onPick }: { label: string; any: string; list: Choice[]; value: string | null; onPick: (v: string | undefined) => void }) {
  const now = value === null ? null : (list.find((c) => c.value === value)?.name ?? label);
  const item = (c: Choice, on: boolean, v: string | undefined) => (
    <DropdownMenuItem key={c.value} className={MENU_ITEM} onSelect={() => onPick(v)}>
      <span className="min-w-0 flex-1 truncate">{c.name}</span>
      {c.about && <span className="max-w-32 truncate text-13 text-muted-foreground">{c.about}</span>}
      <CheckIcon className={cn("size-4 !text-foreground", !on && "invisible")} strokeWidth={2.5} aria-hidden />
    </DropdownMenuItem>
  );
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" className="req-pick" data-on={now !== null || undefined} aria-label={now ? `${label}: ${now}` : label}>
          <span className="truncate">{now ?? label}</span>
          <ChevronDownIcon className="text-muted-foreground" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-[min(400px,var(--radix-dropdown-menu-content-available-height))] max-w-[min(320px,calc(100vw-24px))] min-w-52 rounded-2xl p-1.5 thin-scroll">
        {item({ value: "", name: any }, value === null, undefined)}
        {list.map((c) => item(c, c.value === value, c.value))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// ---- one request ----

const through = (r: ModelRequest) => nameOf({ id: r.category, kind: r.category, name: r.key });

const Line = memo(function Line({ r, open, onOpen }: { r: ModelRequest; open: boolean; onOpen: (id: number, on: boolean) => void }) {
  const kind = mostly(r);
  const Icon = kind && ICONS[kind];
  const speed = speedOf(r);
  const time = timeLabel(r.at);
  const who = r.person?.name ?? "Removed account";
  const runs = r.outcome === "running";
  return (
    <li className="req animate-in duration-300 fade-in-0 motion-reduce:animate-none" data-id={r.id} data-outcome={r.outcome ?? undefined}>
      <Collapsible open={open} onOpenChange={(o) => onOpen(r.id, o)}>
        <CollapsibleTrigger className="req-row" data-unread={r.input === 0 || undefined} aria-label={spoken(r, time, who, through(r))}>
          <span className="req-time">{time}</span>
          <span className="req-who">{who}</span>
          <span className="req-via">
            {r.category === "key" && <KeyRoundIcon aria-hidden />}
            <span>{through(r)}</span>
            <span className="req-model">{r.modelName}</span>
          </span>
          <span className="req-in">{r.input > 0 ? <Flow way="in">{short(r.input)}</Flow> : "–"}</span>
          <span className="req-kind">
            {Icon && <Icon aria-hidden />}
            {kind && PARTS[kind].name}
          </span>
          <span className="req-split"><Split r={r} /></span>
          <span className="req-out">{r.output > 0 ? <Flow way="out">{short(r.output)}</Flow> : "–"}</span>
          <span className="req-speed">{speed}</span>
          <span className="req-first"><span className="req-label">First token</span>{r.first === null ? "–" : duration(r.first)}</span>
          <span className="req-wait">{r.waited !== null && r.waited >= A_WAIT_MS && `${duration(r.waited)} wait`}</span>
          <span className="req-total">{r.took === null ? "–" : duration(r.took)}</span>
          <span className="req-state">
            {runs && <i aria-hidden />}
            {state(r)}
          </span>
        </CollapsibleTrigger>
        <CollapsibleContent className="fold">
          <Details r={r} />
        </CollapsibleContent>
      </Collapsible>
    </li>
  );
});

/** How much of the prompt was known: a bar of its parts. */
const Split = ({ r }: { r: ModelRequest }) => (
  <span className="req-bar" aria-hidden>
    {partsOf(r).map(({ part, n }) => <span key={part} data-part={part} style={{ flexGrow: n }} />)}
  </span>
);

function Details({ r }: { r: ModelRequest }) {
  const parts = partsOf(r);
  const speed = speedOf(r);
  return (
    <div className="req-details">
      <div>
        <Facts title="Prompt">
          {parts.map(({ part, n }) => (
            <Fact key={part} name={<><i className="use-mark" data-part={part} aria-hidden />{PARTS[part].name}</>} title={PARTS[part].about}>
              {exact(n)}<span className="req-share">{percent(n / r.input)}</span>
            </Fact>
          ))}
          {r.input > 0 ? <Fact name="Tokens in" strong>{exact(r.input)}<span className="req-share" /></Fact> : <Fact name="Tokens in">–</Fact>}
          {r.added !== null && <Fact name="New in this turn" title="What this turn added to the prompt, cached or not">{exact(r.added)}<span className="req-share" /></Fact>}
        </Facts>
        <Facts title="Answer">
          <Fact name="Tokens out" strong>{exact(r.output)}</Fact>
          {r.thinking !== null && <Fact name="Of which thinking">{exact(r.thinking)}</Fact>}
          {speed && <Fact name="Speed">{speed}</Fact>}
        </Facts>
      </div>
      <div>
        <Facts title="Time">
          {timesOf(r).map((t) => <Fact key={t.name} name={t.name} strong={t.strong}>{t.value}</Fact>)}
          {r.outcome === null && <p className="set-note">Not kept yet at that time.</p>}
        </Facts>
        <Facts title="Request">
          <Fact name="Sent">{new Date(r.at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit" })}</Fact>
          {r.key && <Fact name="API key">{r.key}{r.keyDeleted && " (deleted)"}</Fact>}
          <Fact name="Model">{r.model || "–"}</Fact>
          {r.node && <Fact name="Node">{r.node}</Fact>}
        </Facts>
      </div>
      {(r.error || r.estimated || !r.counts) && (
        <p className="req-note">
          {r.error && <>{why(r.error)} </>}
          {r.estimated && <>The tokens are an estimate, because the node&apos;s own numbers {r.outcome === "running" ? "come at the end" : "didn't come"}. </>}
          {!r.counts && r.outcome !== "running" && <>It isn&apos;t counted as usage.</>}
        </p>
      )}
    </div>
  );
}
const Facts = ({ title, children }: { title: string; children: ReactNode }) => (
  <section>
    <h3>{title}</h3>
    <dl>{children}</dl>
  </section>
);
const Fact = ({ name, title, strong, children }: { name: ReactNode; title?: string; strong?: boolean; children: ReactNode }) => (
  <div data-strong={strong || undefined}>
    <dt title={title}>{name}</dt>
    <dd>{children}</dd>
  </div>
);
