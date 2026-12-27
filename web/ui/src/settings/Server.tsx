// Settings, "Server" (admins only): what applies to everyone. Another number is one more <NumberRow>; its limits come from
// the server (server/src/settings.ts).

import { api, type NumberSetting, type ServerSettings as All } from "@/lib/api";
import { Input } from "@/components/ui/input";
import { entered } from "@/lib/session";
import { useApp } from "@/state";
import { Switch } from "radix-ui";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { FormError } from "@/components/fields";
import { ElectricityPart } from "./Electricity";
import { Row } from "./Row";

export function ServerSettings() {
  const [all, setAll] = useState<All | null>(null);
  const [error, setError] = useState<string>();
  useEffect(() => void api.serverSettings().then(setAll, (err: Error) => setError(err.message)), []);
  if (!all) return <FormError>{error}</FormError>;
  const change = async (c: Record<string, number | string | null>) => setAll(await api.changeServerSettings(c));
  const seconds = (tokens: number) => (all.tokensPerS ? Math.max(1, Math.round(tokens / all.tokensPerS)) : null);
  return (
    <div className="animate-in duration-150 fade-in-0 motion-reduce:animate-none">
      <AppName {...all.settings.appName} onChange={(name) => change({ appName: name })} />
      <NumberRow
        id="sliceTokens"
        title="Slice length"
        unit="tokens"
        setting={all.settings.sliceTokens}
        onChange={change}
        about={(n) => (
          <>
            How much a reply writes before someone who is waiting gets a turn. Shorter: others wait less, but long replies stand still more often, and each turn writes to the node&apos;s disk. Longer: the other way round.
            {n !== null && seconds(n) !== null && <> At {n.toLocaleString("en-US")} tokens a turn takes about {seconds(n)} s.</>}
          </>
        )}
      />
      <NumberRow
        id="activePeople"
        title="People at the same time"
        unit="people"
        setting={all.settings.activePeople}
        onChange={change}
        about={(n) => (
          <>
            How many people each node answers at the same time, in turns. {n !== null ? `Person ${(n + 1).toLocaleString("en-US")} waits` : "Whoever comes after them waits"} in line until one of them has no reply left. More: fewer wait, but everyone&apos;s replies stand still more often.
          </>
        )}
      />
      <PublicLinks on={all.settings.publicLinks.value === 1} onChange={(on) => change({ publicLinks: on ? 1 : 0 })} />
      <ElectricityPart />
    </div>
  );
}

/** Emptied: the config file's again. */
function AppName({ value, first, max, onChange }: { value: string; first: string; max: number; onChange: (name: string | null) => Promise<void> }) {
  const { user } = useApp();
  const id = useId();
  const [text, setText] = useState(value);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setText(value), [value]);
  const save = async () => {
    const name = text.trim();
    if (name === value) return setText(value);
    try {
      await onChange(name && name !== first ? name : null);
      if (!name) setText(first);
      entered(user, name || first);
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <Row id={id} title="App name" description={error ? <span className="text-destructive" role="alert">{error}</span> : "What it's called on a phone or computer it's installed on, and on the sign-in page. Where it's installed already, the old name may stay until it's added again."} below>
      <Input
        value={text}
        placeholder={first}
        maxLength={max}
        aria-labelledby={id}
        aria-invalid={!!error}
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        onChange={(e) => {
          setText(e.target.value);
          setError(null);
        }}
        onBlur={() => void save()}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") setText(value);
        }}
        className="h-9 w-[220px] shrink-0 rounded-xl px-3 text-16 shadow-none max-sm:w-full md:text-sm"
      />
    </Row>
  );
}

function PublicLinks({ on, onChange }: { on: boolean; onChange: (on: boolean) => Promise<void> }) {
  const id = useId();
  const [error, setError] = useState<string | null>(null);
  return (
    <Row id={id} title="Public links" description={error ? <span className="text-destructive" role="alert">{error}</span> : "People can share artifacts with anyone who has the link, without signing in. Off: these links stop working at once, for everyone but their owner. They work again when you turn this back on."}>
      <Switch.Root checked={on} onCheckedChange={(v) => void onChange(v).then(() => setError(null), (err: Error) => setError(err.message))} aria-labelledby={id} className="wg-switch">
        <Switch.Thumb className="wg-switch-thumb" />
      </Switch.Root>
    </Row>
  );
}

function NumberRow({ id, title, unit, setting: s, about, onChange }: { id: string; title: string; unit: string; setting: NumberSetting; about: (n: number | null) => ReactNode; onChange: (c: Record<string, number | null>) => Promise<void> }) {
  const label = useId();
  const field = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(String(s.value));
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => setText(String(s.value)), [s.value]);
  const n = /^\d+$/.test(text.replace(/[\s,]/g, "")) ? Number(text.replace(/[\s,]/g, "")) : null;
  const fits = n !== null && n >= s.min && n <= s.max;
  const save = async (v: number | null) => {
    if (v === s.value) return setText(String(s.value));
    if (v === null && !fits && text !== "" && s.value === s.first) return;
    try {
      await onChange({ [id]: v });
      setError(null);
      setSaved(true);
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const leave = () => {
    if (text.trim() === "") return setText(String(s.value));
    if (!fits) return setError(`Use a whole number from ${s.min.toLocaleString("en-US")} to ${s.max.toLocaleString("en-US")}.`);
    void save(n);
  };
  return (
    <Row id={label} title={title} description={about(fits ? n : null)} below>
      <div className="flex shrink-0 flex-col items-end gap-1.5 max-sm:items-stretch">
        <label className="set-field w-[150px] max-sm:w-full" data-wrong={!!error}>
          <input
            ref={field}
            value={text}
            inputMode="numeric"
            autoComplete="off"
            aria-labelledby={label}
            aria-invalid={!!error}
            aria-describedby={`${label}-note`}
            onChange={(e) => {
              setText(e.target.value);
              setError(null);
              setSaved(false);
            }}
            onBlur={leave}
            onKeyDown={(e) => {
              if (e.key === "Enter") leave();
              if (e.key === "Escape") {
                setText(String(s.value));
                setError(null);
              }
            }}
          />
          <span>{unit}</span>
        </label>
        <div id={`${label}-note`} role="status" className="min-h-[18px] text-right text-13 leading-l18 text-muted-foreground max-sm:text-left">
          {error ? (
            <span className="text-destructive">{error}</span>
          ) : s.value !== s.first ? (
            <button type="button" onClick={() => void save(null)} className="rounded-sm underline decoration-dotted underline-offset-4 outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50">
              Back to {s.first.toLocaleString("en-US")}
            </button>
          ) : saved ? (
            "Saved"
          ) : (
            `${s.min.toLocaleString("en-US")} to ${s.max.toLocaleString("en-US")}`
          )}
        </div>
      </div>
    </Row>
  );
}
