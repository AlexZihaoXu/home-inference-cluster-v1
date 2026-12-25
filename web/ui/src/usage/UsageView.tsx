// One person's use in a period: the totals, a chart over time and the categories. Their own page and the admin's page about
// them show the same.

import type { FirstToken, UsageReport, UsageValue } from "@/lib/api";
import { duration } from "@/lib/stats";
import { SETTINGS_PATH, useApp } from "@/state";
import { useLink } from "@/settings/parts";
import { ArrowDownIcon, ArrowUpIcon, HardDriveIcon, MemoryStickIcon } from "lucide-react";
import { Flow } from "@/components/InOut";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { ReactNode } from "react";
import { Amount } from "./Amount";
import { colourOf, nameOf } from "./categories";
import { change, exact, money, percent, short } from "./format";
import { beforeLabel, type Period } from "./period";
import { CostKey, TimeChart } from "./TimeChart";
import "./usage.css";

export function Headline({ report, period }: { report: UsageReport; period: Period }) {
  const { total: t, before } = report;
  const c = before === null || t.tokens === 0 ? null : change(t.tokens, before);
  const Arrow = c?.direction === "up" ? ArrowUpIcon : ArrowDownIcon;
  return (
    <section aria-label="Totals">
      <div className="use-head">
        <div className="min-w-0">
          <div className="use-hero">
            <Amount n={t.tokens} focusable />
            <small>{t.tokens === 1 ? "token" : "tokens"}</small>
          </div>
          <div className="use-change">
            {c ? (
              <>
                {c.direction && <Arrow aria-hidden />}
                <span title={`${exact(before!)} tokens`}>
                  {c.text.replace(/^./, (x) => x.toUpperCase())} {beforeLabel(period, report)}
                </span>
              </>
            ) : (
              <span>Input and output together</span>
            )}
          </div>
        </div>
        <dl className="use-figures">
          <Figure name="In and out">
            <span className="use-pair">
              <Flow way="in"><Amount n={t.input} focusable /></Flow>
              <Flow way="out"><Amount n={t.output} focusable /></Flow>
            </span>
          </Figure>
          <CacheRate t={t} />
          <Figure name="Requests"><Amount n={t.requests} focusable /></Figure>
          <Figure name="Avg. first token"><FirstTokenAverage first={t.first} /></Figure>
        </dl>
      </div>
      <Elsewhere value={t.value} report={report} />
    </section>
  );
}

/** From sending to the first token, on average, and which requests that is about. */
function FirstTokenAverage({ first }: { first: FirstToken }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="use-exact" tabIndex={0}>{first ? duration(first.ms) : "–"}</span>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="max-w-64 text-[13px]">
        {first ? `Average time to the first token over ${exact(first.n)} ${first.n === 1 ? "request" : "requests"} from chats and API keys, the wait for a turn included.` : "No request in this period says when its first token came."} Chat titles aren&apos;t counted{first && ", nor are older requests without a time"}.
      </TooltipContent>
    </Tooltip>
  );
}

/** How much of the input the model knew already: from memory at once, or loaded from the node's disk. */
function CacheRate({ t }: { t: UsageReport["total"] }) {
  if (t.input === 0) return null;
  const part = (n: number, Icon: typeof HardDriveIcon, where: string) => (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="use-cache" tabIndex={0}>
          <Icon aria-hidden />
          <span className="sr-only">{where}: </span>
          {percent(n / t.input)}
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom">{exact(n)} tokens {where}</TooltipContent>
    </Tooltip>
  );
  return (
    <Figure name="Cache rate" title="Input the model had read before and didn't have to read again">
      <span className="use-pair">
        <span title={`${exact(t.cached)} of ${exact(t.input)} tokens`}>{percent(t.cached / t.input)}</span>
        {part(t.cached - t.disk, MemoryStickIcon, "still in memory (hot)")}
        {part(t.disk, HardDriveIcon, "loaded from disk (cold)")}
      </span>
    </Figure>
  );
}

export const Figure = ({ name, title, children }: { name: string; title?: string; children: ReactNode }) => (
  <div>
    <dt title={title}>{name}</dt>
    <dd>{children}</dd>
  </div>
);

/** The estimate, or why there is none. */
function Elsewhere({ value, report }: { value: UsageValue; report: UsageReport }) {
  const { user } = useApp();
  const link = useLink(`${SETTINGS_PATH}/models`);
  if (report.total.tokens === 0) return null;
  const admin = user.role === "admin";
  if (value.usd === null) {
    // Someone who can't set prices has no use for knowing that there are none.
    if (!admin) return null;
    return (
      <p className="use-value use-value-row">
        No prices set{report.anyPrices ? " for the models used" : ""}. With <a {...link} className="text-link underline-offset-4 hover:underline">prices for the models</a>, this shows what it would have cost elsewhere.
      </p>
    );
  }
  return (
    <p className="use-value use-value-row">
      Would have cost about <strong>{value.usd > 0 && value.usd < 0.01 ? "less than $0.01" : money(value.usd)}</strong> elsewhere <span className="whitespace-nowrap">(estimated)</span>
      {value.unpriced > 0 && <>, without {short(value.unpriced)} tokens of models that have no price</>}
    </p>
  );
}

export function Categories({ report }: { report: UsageReport }) {
  const all = report.total.tokens;
  if (all === 0) return null;
  return (
    <section aria-label="By category">
      <h2 className="use-title mb-3">By category</h2>
      <ul className="use-cats">
        {report.categories.map((c) => (
          <li key={c.id}>
            <div>
              <span className="flex min-w-0 items-center gap-2.5">
                <i className="use-mark" style={{ background: colourOf(c) }} aria-hidden />
                <span className="truncate">{nameOf(c)}</span>
                {c.kind === "key" && c.name && <span className="shrink-0 text-[13px] text-muted-foreground">{c.deleted ? "Deleted API key" : "API key"}</span>}
              </span>
              <span className="use-num font-medium"><Amount n={c.tokens} /></span>
              <span className="use-num text-muted-foreground">{percent(c.tokens / all)}</span>
            </div>
            <div className="use-bar" aria-hidden>
              <span style={{ width: `${(c.tokens / all) * 100}%`, background: colourOf(c) }} />
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** `empty`: what to say when nothing was ever used. `children`: more sections, under the categories. */
export function UsageView({ report, period, stale, empty, children }: { report: UsageReport; period: Period; stale: boolean; empty: ReactNode; children?: ReactNode }) {
  if (!report.everUsed) return <Nothing>{empty}</Nothing>;
  return (
    <div className="use-page animate-in duration-150 fade-in-0 motion-reduce:animate-none" data-stale={stale} aria-busy={stale}>
      <Headline report={report} period={period} />
      <div>
        <TimeChart report={report} />
        <CostKey report={report} />
      </div>
      <Categories report={report} />
      {children}
      <Estimated n={report.total.estimated} />
    </div>
  );
}

export function Nothing({ children }: { children: ReactNode }) {
  return <p className="set-note border-t pt-4 text-[14px]">{children}</p>;
}

export function Estimated({ n }: { n: number }) {
  if (n === 0) return null;
  return (
    <p className="set-note">
      {n === 1 ? "One reply was" : `${exact(n)} replies were`} stopped or broke off; the tokens of {n === 1 ? "that one" : "those"} are an estimate.
    </p>
  );
}
