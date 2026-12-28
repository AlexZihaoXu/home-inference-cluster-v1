// Settings, "Notifications": whether this device gets them, which ones, what they say, and one's other devices.

import { FormError } from "@/components/fields";
import { Toggle } from "@/components/Toggle";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent } from "@/components/ui/collapsible";
import { ApiError } from "@/lib/api";
import { useStable } from "@/lib/use-stable";
import { type Device, type Kind, type Notifications, notifications } from "@/notifications/calls";
import { abilityOf, type Facts, facts, isFor, nameOf, subscribe, subscription, unsubscribe } from "@/notifications/device";
import { useApp } from "@/state";
import { MonitorIcon, SmartphoneIcon } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { aboutDevice, aboutHere, testSent } from "./device-text";
import { Item, List, Sign } from "./List";
import { useLast } from "./parts";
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
  const kind = (k: Kind) => ({ on: all.kinds[k] === true, onChange: (on: boolean) => void change((n) => ({ ...n, kinds: { ...n.kinds, [k]: on } }), () => notifications.change({ kinds: { [k]: on } })) });
  return (
    <div className="animate-in duration-150 fade-in-0 motion-reduce:animate-none">
      {error && <div className="mb-3"><FormError>{error}</FormError></div>}
      <ThisDevice all={all} here={here} onBusy={() => ++changes.current} onChange={(n) => (++changes.current, setNow(n))} onReached={() => void look()} />
      <Which kind={kind} nodes={all.kinds.node_down !== undefined} names={all.names} onNames={(names) => void change((n) => ({ ...n, names }), () => notifications.change({ names }))} />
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

function Which({ kind, nodes, names, onNames }: { kind: (k: Kind) => { on: boolean; onChange: (on: boolean) => void }; nodes: boolean; names: boolean; onNames: (on: boolean) => void }) {
  const id = useId();
  return (
    <>
      <div className={PART}>
        <Part title="Chats" description="What happens in your chats here, while you aren't looking at them.">
          <Row id={`${id}-chat`} title="Answers" description="An answer that took a while is ready, or stopped with an error.">
            <Toggle {...kind("chat_done")} labelledBy={`${id}-chat`} />
          </Row>
        </Part>
      </div>
      <div className={PART}>
        <Part title="Coding sessions" description="What happens in pi, the coding agent on your computer.">
          <Row id={`${id}-question`} title="Questions" description="pi waits for your answer or your permission. Only with remote control on.">
            <Toggle {...kind("pi_question")} labelledBy={`${id}-question`} />
          </Row>
          <Row id={`${id}-error`} title="Errors" description="pi stopped with an error after a minute or more. Only with remote control on.">
            <Toggle {...kind("pi_error")} labelledBy={`${id}-error`} />
          </Row>
          <Row id={`${id}-message`} title="Messages from pi" description="pi writes to you itself, for example when long work is done or you asked it to ping you. Also without remote control.">
            <Toggle {...kind("pi_message")} labelledBy={`${id}-message`} />
          </Row>
        </Part>
      </div>
      {nodes && (
        <div className={PART}>
          <Part title="Nodes" description="The machines that the models run on. Only admins have this.">
            <Row id={`${id}-node`} title="Node offline" description="A node can't answer for a minute or more and no admin stopped it, and when it's back.">
              <Toggle {...kind("node_down")} labelledBy={`${id}-node`} />
            </Row>
          </Part>
        </div>
      )}
      <div className={PART}>
        <Part title="Privacy" description="What others could read on your lock screen. Messages from pi are always shown in full.">
          <Row id={`${id}-names`} title="Show names" description={names ? "A notification says which chat or session it is, for example “Fix the login page: pi needs your answer”" : "A notification only says “pi needs your answer”, not in which session"}>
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
        <List empty="None yet.">{list.map((d) => <Line key={d.id} device={d} onRemove={() => onRemove(d)} />)}</List>
      </Part>
    </div>
  );
}

function Line({ device: d, onRemove }: { device: Device; onRemove: () => Promise<void> }) {
  const [going, setGoing] = useState(false);
  return (
    <Item sign={<Sign Icon={/ on (iPhone|iPad|Android)$|^(iPhone|iPad|Android)$/.test(d.name) ? SmartphoneIcon : MonitorIcon} />} name={d.name} tag={d.here ? "This device" : undefined} about={aboutDevice(d)}>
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
    </Item>
  );
}
