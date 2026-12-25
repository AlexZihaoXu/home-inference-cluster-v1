// Settings, "Models" (admins only): a card for each model the node offers or has offered, with its name here and its prices.

import { FormError } from "@/components/fields";
import { Button } from "@/components/ui/button";
import { api, ApiError, type ModelCard, type ModelList, type Prices } from "@/lib/api";
import { cn } from "@/lib/utils";
import { percent } from "@/usage/format";
import { useEffect, useId, useState } from "react";
import { Choice } from "@/nodes/EngineOptions";
import "@/nodes/nodes.css";
import { useApp } from "@/state";
import { Row } from "./Row";

const STATES = { online: "Online", offline: "Offline", gone: "Not offered now" } as const;

export function ModelSettings() {
  const [all, setAll] = useState<ModelList | null>(null);
  const [error, setError] = useState<string>();
  useEffect(() => void api.models().then(setAll, (err: Error) => setError(err.message)), []);
  if (!all) return <FormError>{error}</FormError>;
  const change = async (c: { id: string; name?: string; prices?: Prices | null }) => {
    const r = await api.changeModel(c);
    setAll((old) => ({ ...old, ...r }));
  };
  return (
    <div className="animate-in duration-150 fade-in-0 motion-reduce:animate-none">
      {all.models.length === 0 && <p className="set-note border-t pt-4">No node has listed any models yet. They show up here once one has been online.</p>}
      {(all.models.length > 1 || all.chosen !== null) && <DefaultModel all={all} onChange={(r) => setAll((old) => ({ ...old, ...r }))} />}
      {all.models.map((m) => (
        <Card key={m.id} model={m} shareDays={all.shareDays ?? 30} onChange={change} />
      ))}
    </div>
  );
}

const ANY = "";
/** Which one replies use, where there are several. */
function DefaultModel({ all, onChange }: { all: ModelList; onChange: (r: ModelList) => void }) {
  const id = useId();
  const { refreshBoot } = useApp();
  const [error, setError] = useState<string>();
  const nameOf = (m: string | null) => all.models.find((x) => x.id === m)?.name ?? m ?? "none";
  const choose = (v: string) => {
    setError(undefined);
    api.chooseModel(v === ANY ? null : v).then((r) => (onChange(r), void refreshBoot()), (err: Error) => setError(err.message));
  };
  const now = all.models.find((m) => m.id === all.chosen);
  return (
    <div className="mb-5 [&>div]:border-b">
      <Row
        id={`${id}-default`}
        title="Model for replies"
        description={error ? <span className="text-destructive" role="alert">{error}</span> : now && now.state !== "online" ? `${nameOf(all.chosen)} can't be used right now, so nobody gets a reply.` : "For everyone, on the nodes that have it"}
        below
      >
        <Choice
          value={all.chosen ?? ANY}
          values={[ANY, ...all.models.filter((m) => m.state !== "gone" || m.id === all.chosen).map((m) => m.id)]}
          label={(v) => (v === ANY ? `Automatic (${nameOf(all.current)})` : nameOf(v))}
          onChange={choose}
          about={{ "aria-labelledby": `${id}-default` }}
          className="w-[260px] shrink-0 max-sm:w-full"
        />
      </Row>
    </div>
  );
}

type Change = (c: { id: string; name?: string; prices?: Prices | null }) => Promise<void>;

function Card({ model: m, shareDays, onChange }: { model: ModelCard; shareDays: number; onChange: Change }) {
  const takes = ["Text", m.images && "pictures", m.tools && "tools"].filter(Boolean).join(", ");
  return (
    <article className="set-card" aria-label={m.name ?? m.id}>
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <NameField model={m} onChange={onChange} />
          <div className="mt-0.5 truncate font-mono text-[12px] leading-[18px] text-muted-foreground" title={m.id}>
            {m.id}
          </div>
          {m.name && (
            <div className="truncate text-[13px] leading-[18px] text-muted-foreground" title={m.publicId}>
              Programs use the id <span className="font-mono text-[12px]">{m.publicId}</span>
            </div>
          )}
        </div>
        <span className="flex h-7 shrink-0 items-center gap-2 text-[13px] text-muted-foreground">
          <i className="set-dot" data-state={m.state} aria-hidden />
          <span title={m.nodes.join(", ") || undefined}>{STATES[m.state]}{m.nodes.length > 1 && ` on ${m.nodes.length} nodes`}</span>
        </span>
      </div>
      <dl className="set-facts">
        <div>
          <dt>Context</dt>
          <dd>{m.maxContext.toLocaleString("en-US")} tokens</dd>
        </div>
        <div>
          <dt>Takes</dt>
          <dd>{takes}</dd>
        </div>
        <div>
          <dt>Thinking</dt>
          <dd>{m.thinking.length ? m.thinking.join(", ") : "None"}</dd>
        </div>
        <div>
          <dt>Use in {shareDays} days</dt>
          <dd title={`${m.tokens.toLocaleString("en-US")} tokens`}>{m.tokens > 0 ? `${percent(m.share)} of all` : "None"}</dd>
        </div>
      </dl>
      <PriceFields model={m} onChange={onChange} />
    </article>
  );
}

/** Looks like the card's title and is a field. */
function NameField({ model: m, onChange }: { model: ModelCard; onChange: Change }) {
  const id = useId();
  const [value, setValue] = useState(m.name ?? "");
  const [error, setError] = useState<string>();
  useEffect(() => setValue(m.name ?? ""), [m.name]);
  const save = async () => {
    if (value.trim() === (m.name ?? "")) return setValue(m.name ?? "");
    await onChange({ id: m.id, name: value }).catch((err: Error) => setError(err.message));
  };
  return (
    <>
      <input
        value={value}
        placeholder={m.id}
        maxLength={60}
        autoComplete="off"
        aria-label="Name shown to everyone"
        title="Name shown to everyone"
        aria-invalid={!!error}
        aria-describedby={error ? id : undefined}
        onChange={(e) => {
          setValue(e.target.value);
          setError(undefined);
        }}
        onBlur={() => void save()}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") setValue(m.name ?? "");
        }}
        className="-mx-[9px] h-7 w-[calc(100%+18px)] truncate rounded-lg border border-transparent bg-transparent px-2 text-[16px] font-semibold transition-colors outline-none placeholder:text-foreground hover:border-input focus:border-ring focus:ring-[3px] focus:ring-ring/50 focus:placeholder:text-muted-foreground"
      />
      {error && <div id={id}><FormError>{error}</FormError></div>}
    </>
  );
}

const FIELDS = [["input", "Input"], ["cached", "Cached input"], ["output", "Output"]] as const;
type Texts = Record<keyof Prices, string>;
const textsOf = (p: Prices | null): Texts => ({ input: String(p?.input ?? ""), cached: String(p?.cached ?? ""), output: String(p?.output ?? "") });

function PriceFields({ model: m, onChange }: { model: ModelCard; onChange: Change }) {
  const id = useId();
  const [texts, setTexts] = useState(() => textsOf(m.prices));
  const [error, setError] = useState<{ field: string; text: string } | null>(null);
  const [state, setState] = useState<"" | "busy" | "saved">("");
  const saved = textsOf(m.prices);
  const wrong = (field: string, text: string) => {
    setError({ field, text });
    document.getElementById(`${id}-${field}`)?.focus();
  };
  const changed = FIELDS.some(([k]) => texts[k].trim() !== saved[k]);
  const undo = () => {
    setTexts(saved);
    setError(null);
  };
  const save = async () => {
    if (!changed || state === "busy") return;
    const empty = FIELDS.every(([k]) => !texts[k].trim());
    const prices = {} as Prices;
    if (!empty) {
      for (const [k] of FIELDS) {
        const t = texts[k].trim().replace(/^\$/, "").replace(",", ".");
        if (!t) return wrong(k, "Set all three prices, or none.");
        if (!/^(\d+\.?\d*|\.\d+)$/.test(t)) return wrong(k, "Use a price like 0.25.");
        prices[k] = Number(t);
      }
    }
    setState("busy");
    try {
      await onChange({ id: m.id, prices: empty ? null : prices });
      setTexts(textsOf(empty ? null : prices));
      setError(null);
      setState("saved");
    } catch (err) {
      wrong(err instanceof ApiError ? (err.field ?? "") : "", (err as Error).message);
      setState("");
    }
  };
  return (
    <form
      className="set-prices" data-setting="Prices"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      onKeyDown={(e) => e.key === "Escape" && undo()}
    >
      {/* As high with the buttons as without. */}
      <div className="flex h-8 items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-sm leading-5 font-medium">Prices</div>
          <div className="truncate text-[13px] leading-[18px] text-muted-foreground">US dollars per million tokens</div>
        </div>
        {changed ? (
          <div className="flex shrink-0 gap-2">
            <Button type="button" variant="ghost" className="h-8 rounded-full px-3 text-muted-foreground" onClick={undo}>
              Undo
            </Button>
            <Button type="submit" className="h-8 rounded-full px-3.5" aria-busy={state === "busy"}>
              Save
            </Button>
          </div>
        ) : (
          <span role="status" className="shrink-0 text-[13px] text-muted-foreground">
            {state === "saved" ? "Saved" : m.prices ? "" : "No price set"}
          </span>
        )}
      </div>
      <div className="set-price-fields">
        {FIELDS.map(([k, label]) => (
          <div key={k} className="min-w-0">
            <label htmlFor={`${id}-${k}`} className="mb-1 block truncate text-[13px] leading-[18px] text-muted-foreground">
              {label}
            </label>
            <label className={cn("set-field gap-1")} data-wrong={error?.field === k}>
              <span aria-hidden>$</span>
              <input
                id={`${id}-${k}`}
                value={texts[k]}
                placeholder="–"
                inputMode="decimal"
                autoComplete="off"
                aria-invalid={error?.field === k}
                aria-describedby={error ? `${id}-error` : undefined}
                onChange={(e) => {
                  setTexts({ ...texts, [k]: e.target.value });
                  setError(null);
                  setState("");
                }}
              />
            </label>
          </div>
        ))}
      </div>
      {error && <div id={`${id}-error`} className="mt-2"><FormError>{error.text}</FormError></div>}
    </form>
  );
}
