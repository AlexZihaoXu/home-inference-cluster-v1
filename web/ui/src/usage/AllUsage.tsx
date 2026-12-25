// Settings, "Usage" for admins: everyone together, the people ranked by what they used, and one person's use. The address
// has the period, the order and the person. Numbers only: no chat can be reached from here.

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { MENU_ITEM } from "@/components/ChatMenu";
import { api, type AllUsageReport, type PersonUsage } from "@/lib/api";
import { initialsOf } from "@/lib/initials";
import { duration } from "@/lib/stats";
import { dayInText, dayLabel, separatorLabel } from "@/lib/time";
import { cn } from "@/lib/utils";
import { Head, Tag, useLink, useScrollPlace } from "@/settings/parts";
import { SETTINGS_PATH, useApp } from "@/state";
import { ArrowDownIcon, ArrowLeftIcon, ArrowUpIcon, CheckIcon, ChevronDownIcon, ChevronRightIcon, HardDriveIcon, LogsIcon, MemoryStickIcon, SearchIcon, UserRoundXIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Amount } from "./Amount";
import { colourOf, nameOf, stacked } from "./categories";
import { useReport } from "./data";
import { Electricity } from "./Electricity";
import type { Measure } from "./energy";
import { Failed } from "./Failed";
import { exact, money, percent, short } from "./format";
import { daysLabel } from "./period";
import { PeriodPicker } from "./PeriodPicker";
import { type Order, orderIn, orderText, ranked, type Sort } from "./ranking";
import { CostMark, hasCost, TimeChart } from "./TimeChart";
import { Flow } from "@/components/InOut";
import { Estimated, Headline, Nothing, UsageView } from "./UsageView";
import { usePeriod } from "./use-period";
import "./usage.css";

const PAGE = `${SETTINGS_PATH}/all-usage`;
/** The id the server uses for accounts that are gone. */
const REMOVED = "removed";
/** Whether the electricity section shows kWh or money: in the address, like the period. */
const measureIn = (q: URLSearchParams): Measure => (q.get("electricity") === "cost" ? "cost" : "kwh");
const measureText = (m: Measure) => ({ electricity: m === "cost" ? m : undefined });
/** With more people than this there's a field to search them. */
const SEARCH_FROM = 8;

export function AllUsage({ rest }: { rest: string }) {
  return rest ? <OnePerson key={rest} id={rest} /> : <Everyone />;
}

function Everyone() {
  const { period, setPeriod, asked, query, change } = usePeriod();
  const { data, stale, error, retry } = useReport(`all?${asked}`, () => api.allUsage(asked));
  const electricity = useReport(`electricity?${asked}`, () => api.electricity(asked));
  const place = useScrollPlace("all-usage", data !== null && (electricity.data !== null || electricity.error !== null));
  return (
    <div ref={place.ref}>
      <Head title="Usage of everyone" action={<PeriodPicker value={period} onChange={setPeriod} />}>
        {daysLabel(period, data)}
      </Head>
      {error && <Failed retry={retry}>{error}</Failed>}
      {data && !data.everUsed && <Nothing>Nobody has used anything yet.</Nothing>}
      {data?.everUsed && (
        <div className="use-page animate-in duration-150 fade-in-0 motion-reduce:animate-none" data-stale={stale} aria-busy={stale}>
          <Headline report={data} period={period} />
          <div>
            <TimeChart report={data} height={150} />
            {(data.categories.length > 1 || hasCost(data)) && (
              <ul className="use-keys mt-3" aria-hidden>
                {stacked(data.categories).map((c) => (
                  <li key={c.id}>
                    <i className="use-mark" style={{ background: colourOf(c) }} />
                    {nameOf(c)}
                  </li>
                ))}
                <CostMark report={data} />
              </ul>
            )}
          </div>
          <Electricity loaded={electricity} person={null} aged={stale} measure={measureIn(query)} onMeasure={(m) => change(measureText(m))} onOpen={place.keep} />
          <People report={data} order={orderIn(query.get("sort"))} search={query.get("q") ?? ""} change={change} onOpen={place.keep} />
          <Estimated n={data.total.estimated} />
        </div>
      )}
    </div>
  );
}

const HEADS: Array<{ by: Sort; label: string; right?: boolean }> = [
  { by: "name", label: "Name" },
  { by: "tokens", label: "Tokens", right: true },
  { by: "cache", label: "Cache", right: true },
  { by: "first", label: "First token", right: true },
  { by: "value", label: "Value", right: true },
  { by: "last", label: "Last use", right: true },
];

function People({ report, order, search, change, onOpen }: { report: AllUsageReport; order: Order; search: string; change: (v: Record<string, string | undefined>) => void; onOpen: () => void }) {
  const { used, unused } = ranked(report.people, order, search);
  const all = report.total.tokens;
  const prices = report.anyPrices;
  const heads = HEADS.filter((h) => h.by !== "value" || prices);
  const sort = (by: Sort) => change({ sort: orderText({ by, reversed: order.by === by && !order.reversed }) });
  const head = (by: Sort) => {
    const h = heads.find((x) => x.by === by)!;
    const on = order.by === by;
    // The arrow says which way the list goes: names from A down, numbers from the largest down.
    const Arrow = order.reversed ? ArrowUpIcon : ArrowDownIcon;
    return (
      <div role="columnheader" aria-sort={!on ? "none" : (by === "name") === !order.reversed ? "ascending" : "descending"} className={cn(h.right && "text-right", by === "first" && "use-first")} title={by === "first" ? "Average time to the first token" : undefined}>
        <button type="button" className={cn("use-sort", h.right && "flex-row-reverse")} data-on={on} onClick={() => sort(by)}>
          {h.label}
          <Arrow aria-hidden />
        </button>
      </div>
    );
  };
  const row = (p: PersonUsage) => <Person key={p.id} p={p} all={all} prices={prices} onOpen={onOpen} />;
  return (
    <section aria-label="People">
      <div className="mb-1 flex min-h-8 items-center justify-between gap-3 max-md:mb-2.5">
        <h2 className="use-title">People</h2>
        <div className="flex items-center gap-2">
          {report.people.length > SEARCH_FROM && (
            <label className="set-field set-search">
              <SearchIcon aria-hidden />
              <input type="search" value={search} placeholder="Search" aria-label="Search people" onChange={(e) => change({ q: e.target.value || undefined })}  />
            </label>
          )}
          <div className="md:hidden">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button type="button" className="use-sort pl-1" data-on aria-label={`Sorted by ${heads.find((h) => h.by === order.by)?.label ?? "Tokens"}`}>
                  {heads.find((h) => h.by === order.by)?.label ?? "Tokens"}
                  <ChevronDownIcon aria-hidden />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-44 rounded-2xl p-1.5">
                {heads.map((h) => (
                  <DropdownMenuItem key={h.by} className={MENU_ITEM} onSelect={() => change({ sort: orderText({ by: h.by, reversed: false }) })}>
                    <span className="flex-1">{h.label}</span>
                    {order.by === h.by && <CheckIcon className="!text-foreground" />}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </div>
      <div role="table" aria-label="People by use" className="use-people" data-value={prices}>
        <div role="row" className="use-heads">
          {head("name")}
          {head("tokens")}
          {head("cache")}
          {head("first")}
          {prices && head("value")}
          {head("last")}
        </div>
        {used.map(row)}
        {report.removed && !search && (
          <Line
            to={REMOVED}
            onOpen={onOpen}
            avatar={<UserRoundXIcon className="size-4" aria-hidden />}
            name="Removed accounts"
            under="No longer tied to a person"
            u={report.removed}
            all={all}
            prices={prices}
          />
        )}
        {search && unused.map(row)}
      </div>
      {used.length === 0 && (search ? unused.length === 0 : !report.removed) && (
        <p className="set-note border-t py-4">{search ? "Nobody found." : "Nobody used anything in this period."}</p>
      )}
      {!search && unused.length > 0 && (
        <Unused n={unused.length}>
          <div role="table" aria-label="People without use" className="use-people" data-value={prices}>
            {unused.map(row)}
          </div>
        </Unused>
      )}
    </section>
  );
}

function Unused({ n, children }: { n: number; children: ReactNode }) {
  return (
    <Collapsible className="border-t">
      <CollapsibleTrigger className="group/unused flex h-11 w-full items-center gap-1.5 rounded-lg text-left text-[13px] text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50">
        {n === 1 ? "1 person" : `${n} people`} without use in this period
        <ChevronDownIcon className="fold-chevron size-4 group-data-[state=open]/unused:rotate-180" aria-hidden />
      </CollapsibleTrigger>
      <CollapsibleContent className="fold -mx-3 px-3">{children}</CollapsibleContent>
    </Collapsible>
  );
}

const Person = ({ p, all, prices, onOpen }: { p: PersonUsage; all: number; prices: boolean; onOpen: () => void }) => (
  <Line to={p.id} onOpen={onOpen} avatar={initialsOf(p.name)} name={p.name} tag={p.disabled ? "Disabled" : undefined} under={p.email} u={p} all={all} prices={prices} />
);

function Line({ to, onOpen, avatar, name, tag, under, u, all, prices }: {
  to: string; onOpen: () => void; avatar: ReactNode; name: string; tag?: string; under: string; u: Pick<PersonUsage, "tokens" | "input" | "cached" | "disk" | "output" | "first" | "value" | "lastUse">; all: number; prices: boolean;
}) {
  const { settings } = useApp();
  const link = useLink(`${PAGE}/${to}${settings?.search ?? ""}`, onOpen);
  const value = u.value.usd === null ? "–" : money(u.value.usd);
  const last = u.lastUse === null ? "Never" : dayLabel(u.lastUse);
  return (
    <div role="row" className="use-person" onClick={(e) => (e.target as Element).closest(".use-exact") && e.currentTarget.querySelector("a")?.click()}>
      <div role="cell" className="use-who">
        <span className="use-avatar" aria-hidden>{avatar}</span>
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-2 text-sm leading-5 font-medium">
            <a {...link} className="truncate">{name}</a>
            {tag && <Tag>{tag}</Tag>}
          </div>
          <div className="use-under truncate text-[13px] leading-[18px] text-muted-foreground max-md:hidden">{under}</div>
          <div className="use-small use-facts text-[13px] leading-[18px] text-muted-foreground tabular-nums">
            {u.tokens > 0 && <span>{percent(u.tokens / all)}</span>}
            {prices && u.value.usd !== null && <span>{value}</span>}
            <span>{last}</span>
          </div>
          {u.first && <div className="use-first-line text-[13px] leading-[18px] text-muted-foreground tabular-nums">First token {duration(u.first.ms)}</div>}
        </div>
      </div>
      <div role="cell" className="use-num text-sm font-medium" title={`${exact(u.tokens)} tokens`}>
        <span className="use-pair use-in-out">
          <Flow way="in">{short(u.input)}</Flow>
          <Flow way="out">{short(u.output)}</Flow>
        </span>
        <span className="use-small"><Amount n={u.tokens} inLink /></span>
        {u.input > 0 && <span className="use-small text-[13px] leading-[18px] font-normal text-muted-foreground">{percent(u.cached / u.input)} cached</span>}
        {u.tokens > 0 && <Share part={u.tokens / all} className="use-wide" />}
      </div>
      <div role="cell" className="use-num use-wide use-cached text-sm" title={u.input > 0 ? `${exact(u.cached)} of ${exact(u.input)} input tokens were cached: ${exact(u.cached - u.disk)} in memory, ${exact(u.disk)} on disk` : undefined}>
        {u.input > 0 ? (
          <>
            {percent(u.cached / u.input)}
            <span>
              <span className="use-cache"><MemoryStickIcon aria-hidden /><span className="sr-only">in memory: </span>{percent((u.cached - u.disk) / u.input)}</span>
              <span className="use-cache"><HardDriveIcon aria-hidden /><span className="sr-only">on disk: </span>{percent(u.disk / u.input)}</span>
            </span>
          </>
        ) : "–"}
      </div>
      <div role="cell" className="use-num use-wide use-first text-sm" title={u.first ? `Average over ${exact(u.first.n)} ${u.first.n === 1 ? "request" : "requests"} from chats and API keys` : undefined}>{u.first ? duration(u.first.ms) : "–"}</div>
      {prices && <div role="cell" className="use-num use-wide text-sm">{value}</div>}
      <div role="cell" className="use-num use-wide text-[13px] text-muted-foreground" title={u.lastUse === null ? undefined : separatorLabel(u.lastUse)}>{last}</div>
      {u.tokens > 0 && <Share part={u.tokens / all} className="use-small" role="cell" />}
    </div>
  );
}

/** Someone's part of all tokens. */
const Share = ({ part, className, role }: { part: number; className: string; role?: "cell" }) => (
  <div role={role} className={cn("use-share", className)} title={`${percent(part)} of all tokens`}>
    <div className="use-bar" aria-hidden>
      <span style={{ width: `${part * 100}%`, background: "var(--wg-fill)" }} />
    </div>
    <span className="use-num text-[13px] leading-[18px] font-normal text-muted-foreground">{percent(part)}</span>
  </div>
);

function OnePerson({ id }: { id: string }) {
  const { goUp, settings } = useApp();
  const { period, setPeriod, asked, query, change } = usePeriod();
  const { data, stale, error, retry } = useReport(`one/${id}?${asked}`, () => api.personUsage(id, asked));
  const electricity = useReport(`electricity/${id}?${asked}`, () => api.personElectricity(id, asked));
  const back = `${PAGE}${settings?.search ?? ""}`;
  const p = data?.person;
  const since = p && new Date(p.createdAt).toLocaleDateString("en-US", { month: "long", year: "numeric" });
  const about = p && `${p.lastUse === null ? "nothing used yet" : `last use ${dayInText(p.lastUse)}`}, here since ${since}`;
  return (
    <>
      <a
        href={back}
        onClick={(e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
          e.preventDefault();
          goUp(back);
        }}
        className="-ml-1.5 inline-flex h-8 items-center gap-1.5 rounded-lg pr-2.5 pl-1.5 text-[13px] text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 md:-mt-1 max-md:hidden"
      >
        <ArrowLeftIcon className="size-4" aria-hidden />
        Everyone
      </a>
      <header className="mb-6 flex md:mt-3 min-h-10 items-start justify-between gap-4 max-md:flex-col">
        <div className="flex min-h-10 min-w-0 max-w-full items-center gap-3">
          {data && (
            <>
              <span className="use-avatar use-avatar-large" aria-hidden>{p ? initialsOf(p.name) : <UserRoundXIcon className="size-[18px]" />}</span>
              <div className="min-w-0">
                <h1 className="flex min-w-0 items-center gap-2 text-[17px] leading-[22px] font-semibold">
                  <span className="truncate">{p ? p.name : "Removed accounts"}</span>
                  {p && (p.disabled || p.role === "admin") && <Tag>{p.disabled ? "Disabled" : "Admin"}</Tag>}
                </h1>
                <p className="truncate text-[13px] leading-[18px] text-muted-foreground" title={about ?? undefined}>
                  {p ? <>{p.email}<span className="max-md:hidden">, {about}</span></> : "Their tokens stay in the totals, no longer tied to a person"}
                </p>
              </div>
            </>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-3 max-md:w-full max-md:justify-between md:mt-1">
          <span className="text-[13px] text-muted-foreground tabular-nums md:order-none">{daysLabel(period, data)}</span>
          <PeriodPicker value={period} onChange={setPeriod} />
        </div>
      </header>
      {error && <Failed retry={retry}>{error}</Failed>}
      {data && <UsageView report={data} period={period} stale={stale} empty={`${p?.name ?? "This account"} hasn't used anything yet.`}>
        <Electricity loaded={electricity} person={id} aged={stale} measure={measureIn(query)} onMeasure={(m) => change(measureText(m))} />
      </UsageView>}
      {data && <RequestsLink person={id} name={p?.name} search={settings?.search ?? ""} />}
    </>
  );
}

/** To the list of single requests, for this person and period. */
function RequestsLink({ person, name, search }: { person: string; name: string | undefined; search: string }) {
  const q = new URLSearchParams(search);
  const keep = ["period", "from", "to"].flatMap((k) => (q.get(k) ? [[k, q.get(k)!]] : []));
  const link = useLink(`${SETTINGS_PATH}/requests?${new URLSearchParams([...keep, ["person", person]])}`);
  return (
    <a {...link} className="use-more">
      <LogsIcon aria-hidden />
      <span className="truncate">{name ? `Every request from ${name}` : "Every request from removed accounts"}</span>
      <ChevronRightIcon aria-hidden />
    </a>
  );
}
