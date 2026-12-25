// Settings, "Notifications": whether this device gets them, which ones, what they say, and one's other devices.

import { FormError } from "@/components/fields";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent } from "@/components/ui/collapsible";
import { ApiError } from "@/lib/api";
import { useStable } from "@/lib/use-stable";
import { type Device, type Kind, type Notifications, notifications } from "@/notifications/calls";
import { abilityOf, type Facts, facts, isFor, nameOf, subscribe, subscription, unsubscribe } from "@/notifications/device";
import { useApp } from "@/state";
import { Switch } from "radix-ui";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { aboutDevice, aboutHere, testSent } from "./device-text";
import { Tag, useLast } from "./parts";
import { Part, PILL, Row } from "./Row";

interface Here { facts: Facts; subscribed: boolean }
const PART = "mt-[var(--set-part-gap)]";

/** What the server has, and what this browser has of it. The two are brought together where only one of them changed. */
async function load(): Promise<{ all: Notifications; here: Here }> {
  const [all, sub] = await Promise.all([notifications.get(), subscription().catch(() => null)]);
  const f = facts();
  const mine = all.devices.find((d) => d.here);
  const ready = f.permission === "granted";
  if (!mine) return { all, here: { facts: f, subscribed: !!sub && isFor(sub, all.key) } };
  // The browser's side is gone (blocked, or its data was deleted): nothing can reach this device any more.
  if (!sub || !ready) return { all: await notifications.remove(mine.id).catch(() => all), here: { facts: f, subscribed: false } };
  if (isFor(sub, all.key)) return { all, here: { facts: f, subscribed: true } };
  // The server has another key than when it was turned on.
  const now = await subscribe(all.key).then((s) => notifications.add(s, mine.name)).catch(() => null);
  return { all: now ?? all, here: { facts: f, subscribed: !!now } };
}

export function NotificationSettings() {
  const { notify } = useApp();
  const [now, setNow] = useState<{ all: Notifications; here: Here } | null>(null);
  const [error, setError] = useState<string>();
  /** Something is being changed: what was asked before then is old. */
  const changes = useRef(0);
  const look = useCallback(async () => {
    const at = changes.current;
    try {
      const next = await load();
      if (at !== changes.current) return;
      setNow(next);
      setError(undefined);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);
  useEffect(() => {
    void look();
    // Back from the browser's settings, or from another device.
    const again = () => void (!document.hidden && look());
    document.addEventListener("visibilitychange", again);
    window.addEventListener("focus", again);
    return () => {
      document.removeEventListener("visibilitychange", again);
      window.removeEventListener("focus", again);
    };
  }, [look]);

  /** `soon`: shown at once, and taken back if it doesn't work. Returns whether it did. */
  const change = useStable(async (soon: (n: Notifications) => Notifications, send: () => Promise<Notifications>) => {
    const mine = ++changes.current;
    setNow((n) => n && { ...n, all: soon(n.all) });
    try {
      const all = await send();
      if (mine === changes.current) setNow((n) => n && { ...n, all });
      return true;
    } catch (err) {
      notify((err as Error).message);
      if (mine === changes.current) await look();
      return false;
    }
  });
  if (!now) return <FormError>{error}</FormError>;
  const { all, here } = now;
  const kind = (k: Kind) => ({ on: all.kinds[k], onChange: (on: boolean) => void change((n) => ({ ...n, kinds: { ...n.kinds, [k]: on } }), () => notifications.change({ kinds: { [k]: on } })) });
  return (
    <div className="animate-in duration-150 fade-in-0 motion-reduce:animate-none">
      {error && <div className="mb-3"><FormError>{error}</FormError></div>}
      <ThisDevice all={all} here={here} onBusy={() => ++changes.current} onChange={(n) => (++changes.current, setNow(n))} onReached={() => void look()} />
      <Which kind={kind} names={all.names} onNames={(names) => void change((n) => ({ ...n, names }), () => notifications.change({ names }))} />
      <Devices
        list={all.devices}
        onRemove={async (d) => {
          if ((await change((n) => n, () => notifications.remove(d.id))) && d.here) {
            await unsubscribe().catch(() => {});
            setNow((n) => n && { ...n, here: { ...n.here, subscribed: false } });
          }
        }}
      />
    </div>
  );
}

function Toggle({ on, onChange, labelledBy, disabled }: { on: boolean; onChange: (on: boolean) => void; labelledBy: string; disabled?: boolean }) {
  return (
    <Switch.Root checked={on} onCheckedChange={onChange} disabled={disabled} aria-labelledby={labelledBy} className="wg-switch disabled:opacity-50">
      <Switch.Thumb className="wg-switch-thumb" />
    </Switch.Root>
  );
}

function ThisDevice({ all, here, onBusy, onChange, onReached }: { all: Notifications; here: Here; onBusy: () => void; onChange: (n: { all: Notifications; here: Here }) => void; onReached: () => void }) {
  const { product } = useApp();
  const id = useId();
  const mine = all.devices.find((d) => d.here);
  const can = abilityOf(here.facts);
  const on = can === "yes" && here.facts.permission === "granted" && here.subscribed && !!mine;
  /** What the switch is going to; null: nothing is under way. */
  const [to, setTo] = useState<boolean | null>(null);
  /** The browser's question: it's there, or it went away without an answer. */
  const [asks, setAsks] = useState<"now" | "unanswered" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const turnOn = async () => {
    setError(null);
    // The browser only asks right after a click, so nothing comes before it.
    const asked = Notification.requestPermission();
    setAsks(Notification.permission === "default" ? "now" : null);
    const permission = await asked;
    setAsks(permission === "default" ? "unanswered" : null);
    const f = { ...facts(), permission };
    if (permission !== "granted") {
      onChange({ all, here: { facts: f, subscribed: false } });
      return;
    }
    setTo(true);
    onBusy();
    try {
      const s = await subscribe(all.key);
      const next = await notifications.add(s, nameOf(f)).catch(async (err: Error) => {
        await s.unsubscribe().catch(() => {});
        throw err;
      });
      onChange({ all: next, here: { facts: f, subscribed: true } });
    } catch (err) {
      if ((err as Error).name === "NotAllowedError") onChange({ all, here: { facts: facts(), subscribed: false } });
      setError((err as Error).message);
    }
  };
  const turnOff = async () => {
    setError(null);
    setTo(false);
    onBusy();
    try {
      const next = mine ? await notifications.remove(mine.id).catch((err: Error) => (err instanceof ApiError && err.status === 404 ? notifications.get() : Promise.reject(err))) : all;
      await unsubscribe().catch(() => {});
      onChange({ all: next, here: { ...here, subscribed: false } });
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const busy = useRef(false);
  const flip = (next: boolean) => {
    if (busy.current) return;
    busy.current = true;
    void (next ? turnOn() : turnOff()).catch((err: Error) => setError(err.message)).finally(() => {
      busy.current = false;
      setTo(null);
    });
  };
  const shown = to ?? on;
  const tested = useLast(mine ?? null);
  return (
    <>
      <Row id={`${id}-here`} title="This device" description={error ? <span className="text-destructive" role="alert">{error}</span> : asks ? <span role="status">{asks === "now" ? "Your browser is asking you now. Choose Allow." : "Still off: your browser needs your permission. Turn it on to be asked again."}</span> : aboutHere(can, here.facts, product)}>
        <Toggle on={shown} onChange={flip} disabled={can !== "yes"} labelledBy={`${id}-here`} />
      </Row>
      <Collapsible open={shown && !!mine}>
        <CollapsibleContent className="fold">{tested && <Test key={tested.id} device={tested} facts={here.facts} onReached={onReached} />}</CollapsibleContent>
      </Collapsible>
    </>
  );
}

function Test({ device, facts: f, onReached }: { device: Device; facts: Facts; onReached: () => void }) {
  const { product } = useApp();
  const id = useId();
  const [how, setHow] = useState<"new" | "going" | "sent">("new");
  const [error, setError] = useState<string | null>(null);
  const send = async () => {
    setHow("going");
    setError(null);
    try {
      await notifications.test(device.id);
      setHow("sent");
      onReached();
    } catch (err) {
      setHow("new");
      setError((err as Error).message);
    }
  };
  return (
    <Row id={`${id}-test`} title="Test" description={error ? <span className="text-destructive" role="alert">{error}</span> : <span role="status">{how === "sent" ? testSent(f, product) : "See how one looks here"}</span>} sub>
      <Button variant="outline" className={PILL} disabled={how === "going"} onClick={() => void send()}>
        Send a test
      </Button>
    </Row>
  );
}

function Which({ kind, names, onNames }: { kind: (k: Kind) => { on: boolean; onChange: (on: boolean) => void }; names: boolean; onNames: (on: boolean) => void }) {
  const id = useId();
  return (
    <>
      <div className={PART}>
        <Part title="Tell me when" description="The first two are for sessions shared with HIC.">
          <Row id={`${id}-question`} title="pi needs your answer" description="It asks a question, or for permission">
            <Toggle {...kind("pi_question")} labelledBy={`${id}-question`} />
          </Row>
          <Row id={`${id}-done`} title="pi is done" description="After a minute or more, or with an error">
            <Toggle {...kind("pi_done")} labelledBy={`${id}-done`} />
          </Row>
          <Row id={`${id}-message`} title="pi sends you a message" description="When you asked it to tell you, or something matters. Always shown in its own words.">
            <Toggle {...kind("pi_message")} labelledBy={`${id}-message`} />
          </Row>
        </Part>
      </div>
      <div className={PART}>
        <Part title="What they say" description="Others may read it on your lock screen.">
          <Row id={`${id}-names`} title="Show names" description="Which session it is, or its folder">
            <Toggle on={names} onChange={onNames} labelledBy={`${id}-names`} />
          </Row>
        </Part>
      </div>
    </>
  );
}

function Devices({ list, onRemove }: { list: Device[]; onRemove: (d: Device) => Promise<void> }) {
  return (
    <div className={PART} data-setting="Your devices">
      <Part title="Your devices" description="Where your notifications go.">
        {list.length === 0 ? (
          <p className="border-t py-[14px] text-sm leading-5 text-muted-foreground">None yet.</p>
        ) : (
          <ul>
            {list.map((d) => <Line key={d.id} device={d} onRemove={() => onRemove(d)} />)}
          </ul>
        )}
      </Part>
    </div>
  );
}

function Line({ device: d, onRemove }: { device: Device; onRemove: () => Promise<void> }) {
  const [going, setGoing] = useState(false);
  return (
    <li className="flex min-h-[67px] items-center justify-between gap-4 border-t py-[14px]">
      <div className="min-w-0">
        <div className="flex min-w-0 items-center gap-2 text-sm leading-5 font-medium">
          <span className="truncate" title={d.name}>{d.name}</span>
          {d.here && <Tag>This device</Tag>}
        </div>
        <div className="mt-0.5 text-[13px] leading-[18px] text-muted-foreground">{aboutDevice(d)}</div>
      </div>
      <Button
        variant="outline"
        className={PILL}
        aria-label={`Remove ${d.name}`}
        disabled={going}
        onClick={() => {
          setGoing(true);
          void onRemove().finally(() => setGoing(false));
        }}
      >
        Remove
      </Button>
    </li>
  );
}
