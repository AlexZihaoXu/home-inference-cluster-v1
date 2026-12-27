// Electricity on the usage pages: what was used in the period and, for admins, what that cost and by whom. It is asked for
// on its own: the rest of the page neither waits for it nor breaks with it.

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import type { ElectricityReport, Energy, ModelRates, TokenRate } from "@/lib/api";
import { dayInText } from "@/lib/time";
import "@/nodes/nodes.css";
import { useLink } from "@/settings/parts";
import { reveal } from "@/settings/search";
import { SETTINGS_PATH, useApp } from "@/state";
import { ChevronDownIcon } from "lucide-react";
import { RadioGroup } from "radix-ui";
import { type ReactNode, useId } from "react";
import { ColumnChart } from "./ColumnChart";
import type { Loaded } from "./data";
import { amountOf, axisLike, coloursFor, costAlone, costLike, kwhLike, type Measure, piled, rateLike, type User, usersOf } from "./energy";
import { Failed } from "./Failed";
import { exact, percent, short } from "./format";
import { Figure } from "./UsageView";

/** `person`: whose it is; null: everyone's. `aged`: the page around it steps back already while it loads. */
export function Electricity({ loaded, person, aged, measure, onMeasure, onOpen }: {
  loaded: Loaded<ElectricityReport>; person: string | null; aged: boolean; measure: Measure; onMeasure: (m: Measure) => void; onOpen?: () => void;
}) {
  const { data: r, stale, error, retry } = loaded;
  const shown = r?.currency ? measure : "kwh";
  return (
    <section aria-label="Electricity" className="use-electricity" data-stale={stale && !aged} data-empty={!r && !error} aria-busy={!r || stale}>
      <div className="flex min-h-8 items-center justify-between gap-3">
        <h2 className="use-title">Electricity</h2>
        {r && r.since !== null && r.currency && (
          <RadioGroup.Root value={shown} onValueChange={(v) => onMeasure(v as Measure)} orientation="horizontal" aria-label="Show" className="node-tabs">
            <RadioGroup.Item value="kwh">kWh</RadioGroup.Item>
            <RadioGroup.Item value="cost">Cost</RadioGroup.Item>
          </RadioGroup.Root>
        )}
      </div>
      {error && <div className="mt-2"><Failed retry={retry}>{error}</Failed></div>}
      {r && (r.since === null ? <p className="set-note">Nothing measured yet. This fills in while the nodes run.</p> : <Report r={r} person={person} measure={shown} onOpen={onOpen} />)}
    </section>
  );
}

function Report({ r, person, measure, onOpen }: { r: ElectricityReport; person: string | null; measure: Measure; onOpen?: () => void }) {
  const users = person === null ? usersOf(r) : [];
  const parts = person === null ? piled(users) : [{ id: "all", name: "Electricity", colour: coloursFor([person]).get(person)!, keys: [] as string[] }];
  const keys = new Map(parts.map((p) => [p.id, p.keys]));
  const valueOf = (i: number, id: string) => {
    const s = r.series[i]!;
    return person !== null ? amountOf(s.total, measure) : keys.get(id)!.reduce((sum, k) => sum + amountOf(s.parts[k], measure), 0);
  };
  const most = Math.max(...r.series.map((s) => amountOf(s.total, measure)));
  const say = measure === "cost" ? costLike(most, r.currency!) : kwhLike(most);
  const kwh = kwhLike(r.total.wh / 1000);
  const cost = r.currency ? costLike(r.total.cost ?? 0, r.currency) : null;
  const meanwhile = `${exact(r.output)} tokens were written meanwhile${person === null ? "; idle is in it" : ""}`;
  return (
    <>
      <dl className="use-figures use-energy-figures">
        <Figure name="Used">{kwh(r.total.wh / 1000)}</Figure>
        {cost && <Figure name="Cost">{r.total.cost === null ? "–" : costAlone(r.total.cost, r.currency!)}</Figure>}
        {r.tokensPerKwh !== null && <Figure name="Efficiency" title={`Tokens written for each kWh. ${meanwhile}`}>{short(r.tokensPerKwh)} <small>tok/kWh</small></Figure>}
        {r.perMillion !== null && <Figure name="Price overall" title={`All the electricity, by the tokens written. ${meanwhile}`}>{costAlone(r.perMillion, r.currency!)} <small>per million written</small></Figure>}
      </dl>
      <ColumnChart
        title={measure === "cost" ? "Cost of electricity over time" : "Electricity over time, in kWh"}
        series={r.series}
        unit={r.unit}
        tz={r.tz}
        parts={parts}
        valueOf={valueOf}
        height={150}
        axis={(v, all) => axisLike(all, measure === "cost" ? r.currency! : undefined)(v)}
        exact={say}
        sum={(v, i) => (r.series[i]!.end <= r.since! ? "Not measured then" : measure === "cost" && r.series[i]!.total.cost === null && r.series[i]!.total.wh > 0 ? "No price then" : say(v))}
        empty={measure === "cost" && r.total.wh > 0 ? "No price for this period" : "Nothing used in this period"}
      />
      {users.length > 0 && (
        <ul className="use-energy mt-4" data-cost={cost !== null}>
          {users.map((u) => <Line key={u.id} u={u} all={r.total.wh} kwh={kwh} cost={cost} onOpen={onOpen} />)}
        </ul>
      )}
      {r.nodes.length > 1 && (
        <section className="mt-6" aria-label="By node">
          <h3 className="use-title mb-2">By node</h3>
          <ul className="use-energy" data-cost={cost !== null}>
            {r.nodes.map((n) => (
              <li key={n.id}>
                <div className="use-energy-row">
                  <span className="truncate">{n.name}</span>
                  <Numbers e={n} all={r.total.wh} kwh={kwh} cost={cost} />
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      <Notes r={r} person={person} kwh={kwh} />
      <Models models={r.models} measure={measure} currency={r.currency} idle={person === null} />
    </>
  );
}

const KINDS = [["input", "Input"], ["cached", "Cached"], ["output", "Output"]] as const;

/** What a million tokens of each kind need, for each model. `idle`: the numbers above have it in them, these don't. */
function Models({ models, measure, currency, idle }: { models: ModelRates[]; measure: Measure; currency: string | null; idle: boolean }) {
  const [id, about] = [useId(), useId()];
  const known = models.length > 0;
  const missing = models.some((m) => !m.input || !m.cached);
  /** The numbers of a column belong together. */
  const says = KINDS.map(([kind]) => {
    const most = Math.max(...models.map((m) => amountOf(m[kind] ?? undefined, measure)), 0);
    return rateLike(most, measure === "cost" ? currency! : undefined);
  });
  const cell = (r: TokenRate | null, say: (v: number) => string) => {
    if (!r || (measure === "cost" && r.cost === null)) return <span className="text-muted-foreground" title="Not known yet">–</span>;
    const text = say(amountOf(r, measure));
    return r.most && !text.startsWith("<") ? `<${text}` : text;
  };
  return (
    <section className="use-rates" aria-labelledby={id}>
      <h3 id={id} className="use-title">{measure === "cost" ? "Price per million tokens" : "kWh per million tokens"}</h3>
      <p id={about} className="set-note">{known ? `Electricity alone, estimated from everyone's replies${idle ? ", without idle" : ""}.` : "Nothing measured yet. This fills in with the next replies."}</p>
      {known && (
        <div role="table" aria-labelledby={id} aria-describedby={about}>
          <div role="row" className="use-rate-heads">
            <span role="columnheader">Model</span>
            {KINDS.map(([kind, name]) => <span key={kind} role="columnheader" className="use-num" title={ABOUT[kind]}>{name}</span>)}
          </div>
          {models.map((m) => (
            <div key={m.id} role="row">
              <span role="rowheader" className="truncate" title={m.name}>{m.name}</span>
              {KINDS.map(([kind], i) => <span key={kind} role="cell" className="use-num">{cell(m[kind], says[i]!)}</span>)}
            </div>
          ))}
        </div>
      )}
      {known && missing && <p className="set-note mt-3">What isn&apos;t known yet shows up after more replies of different lengths.</p>}
    </section>
  );
}
const ABOUT = { input: "What the model reads for the first time", cached: "What it had read before and didn't have to read again", output: "What it writes, thinking included" };

interface Say { all: number; kwh: (v: number) => string; cost: ((v: number) => string) | null; onOpen?: () => void }

function Numbers({ e, ...say }: { e: Energy } & Say) {
  return (
    <>
      <span className="use-num font-medium">{say.kwh(e.wh / 1000)}</span>
      {say.cost && <span className="use-num">{e.cost === null ? "–" : say.cost(e.cost)}</span>}
      <span className="use-num text-muted-foreground" title={`${percent(e.wh / say.all)} of all electricity`}>{percent(e.wh / say.all)}</span>
    </>
  );
}

/** One line: the mark is also the chart's legend. */
function Line({ u, inside, ...say }: { u: User; /** Of the others: without a mark of its own. */ inside?: boolean } & Say) {
  const numbers = <Numbers e={u} {...say} />;
  const name = (label: ReactNode) => (
    <span className="flex min-w-0 items-center gap-2.5">
      <i className="use-mark" style={{ background: inside ? undefined : u.colour }} aria-hidden />
      <span className="flex min-w-0 items-baseline gap-2.5">
        {label}
        {u.about && <span className="min-w-0 truncate text-13 leading-l18 text-muted-foreground max-md:hidden">{u.about}</span>}
      </span>
    </span>
  );
  const bar = !inside && <div className="use-bar" aria-hidden><span style={{ width: `${(u.wh / say.all) * 100}%`, background: u.colour }} /></div>;
  const row = "use-energy-row";
  if (u.members) {
    return (
      <Collapsible asChild>
        <li>
          <CollapsibleTrigger className={`group/others ${row}`}>
            {name(<span className="flex min-w-0 items-center gap-1">{u.name}<ChevronDownIcon className="fold-chevron size-4 text-muted-foreground group-data-[state=open]/others:rotate-180" aria-hidden /></span>)}
            {numbers}
          </CollapsibleTrigger>
          {bar}
          <CollapsibleContent className="fold -mx-3 px-3">
            <ul className="use-energy-members">{u.members.map((m) => <Line key={m.id} u={m} inside {...say} />)}</ul>
          </CollapsibleContent>
        </li>
      </Collapsible>
    );
  }
  return (
    <li className={u.page ? "use-person" : undefined}>
      <div className={row}>
        {name(u.page ? <PersonLink id={u.id} onOpen={say.onOpen}>{u.name}</PersonLink> : <span className="shrink-0">{u.name}</span>)}
        {numbers}
      </div>
      {bar}
    </li>
  );
}

function PersonLink({ id, onOpen, children }: { id: string; onOpen?: () => void; children: string }) {
  const { settings } = useApp();
  return <a {...useLink(`${SETTINGS_PATH}/all-usage/${id}${settings?.search ?? ""}`, onOpen)} className="truncate">{children}</a>;
}

/** What to know about the numbers, where there is something. */
function Notes({ r, person, kwh }: { r: ElectricityReport; person: string | null; kwh: (v: number) => string }) {
  const { user } = useApp();
  const link = useLink(`${SETTINGS_PATH}/server`);
  const began = r.since !== null && r.series[0] !== undefined && r.since > r.series[0].start;
  const notes = [
    began && <>Measured since {dayInText(r.since!)}.</>,
    person !== null && <>What the machine draws anyway isn&apos;t in it.</>,
    r.currency && r.total.cost !== null && r.unpricedWh > 0 && <>The cost leaves out {kwh(r.unpricedWh / 1000)} {r.nodes.length > 1 ? "from times or places" : "from days"} without a price.</>,
    !r.currency && user.role === "admin" && (
      <>
        With <a {...link} onClick={(e) => (link.onClick(e), e.defaultPrevented && reveal("Price of a kWh"))} className="text-link underline-offset-4 hover:underline">the price of a kWh</a>, this also shows what it cost.
      </>
    ),
  ].filter(Boolean);
  if (!notes.length) return null;
  return <p className="set-note mt-3">{notes.map((n, i) => <span key={i}>{i > 0 && " "}{n}</span>)}</p>;
}
