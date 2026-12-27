// One node's page: how it's doing, its engine and that one's settings, its log, how it's reached, and taking it out.

import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { api, ApiError, type ComputeNode, type EngineSettings } from "@/lib/api";
import { dateTimeLabel } from "@/lib/time";
import { cn } from "@/lib/utils";
import { PILL, Part, Row } from "@/settings/Row";
import { SETTINGS_PATH, useApp } from "@/state";
import { Failed } from "@/usage/Failed";
import { ArrowLeftIcon } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Connection, type Open } from "./Connection";
import { useLive } from "./data";
import { Electricity } from "./Electricity";
import { EngineOptions } from "./EngineOptions";
import { Log } from "./Log";
import { Changes, Fact, Note, State } from "./shared";
import { changesShown, count, gigabytes, nameOf, NONE, replies, running, speed, usedOf } from "./text";

const LIST = `${SETTINGS_PATH}/nodes`;
type Ask = "stop" | "restart" | "remove" | null;

export function NodePage({ id }: { id: string }) {
  const { goUp, refreshBoot } = useApp();
  const { data: n, error, gone, again, put } = useLive(`node/${id}`, () => api.node(id).then((r) => r.node));
  const [ask, setAsk] = useState<Ask>(null);
  const [open, setOpen] = useState<Open>(null);
  /** Why the last button didn't do what it says. */
  const [failed, setFailed] = useState<string | null>(null);
  /** Its engine was seen: that part stays when the node can't be reached for a moment, with what was typed there. */
  const known = useRef(false);
  if (n?.engine.state) known.current = true;
  const connection = useRef<HTMLDivElement>(null);
  // It's gone once its last reply was written.
  const leaving = n?.after === "remove";
  useEffect(() => {
    if (gone && leaving) goUp(LIST);
  }, [gone, leaving, goUp]);

  const act = async (what: Promise<{ node: ComputeNode }>) => {
    setFailed(null);
    try {
      put((await what).node);
      void refreshBoot();
    } catch (err) {
      setFailed((err as Error).message);
      void again();
    }
  };
  const yes = async (what: NonNullable<Ask>, now: boolean) => {
    if (what !== "remove") return act(api.nodeEngine(id, what, now));
    setFailed(null);
    try {
      const left = (await api.removeNode(id, now)).nodes.find((x) => x.id === id);
      void refreshBoot();
      if (left) put(left);
      else goUp(LIST);
    } catch (err) {
      setFailed((err as Error).message);
    }
  };
  return (
    <>
      <a
        href={LIST}
        onClick={(e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
          e.preventDefault();
          goUp(LIST);
        }}
        className="-ml-1.5 inline-flex h-8 items-center gap-1.5 rounded-lg pr-2.5 pl-1.5 text-13 text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 md:-mt-1 max-md:hidden"
      >
        <ArrowLeftIcon className="size-4" aria-hidden />
        All nodes
      </a>
      {gone && !leaving && <p className="set-note border-t pt-4 text-14 md:mt-3">This node isn&apos;t here any more.</p>}
      {error && !gone && !n && <div className="md:mt-3"><Failed retry={() => void again()}>{error}</Failed></div>}
      {n && !gone && (
        <div className="animate-in duration-150 fade-in-0 motion-reduce:animate-none">
          <header className="mb-5 flex items-start justify-between gap-4 md:mt-3">
            <div className="min-w-0">
              <h1 className="truncate text-17 leading-l22 font-semibold">{nameOf(n)}</h1>
              <p className="mt-0.5 truncate font-mono text-12 leading-l18 text-muted-foreground" title={n.address}>{n.address}</p>
            </div>
            <State node={n} />
          </header>
          <div className="flex flex-col gap-3 not-empty:mb-5" role="status">
            <Waiting node={n} onNow={(what) => void yes(what, true)} onCancel={() => void act(api.cancelNode(id))} />
            {n.why && <Note tone="bad"><p>{n.why}</p></Note>}
            {(failed ?? n.trouble) && <Note tone="bad"><p>{failed ?? n.trouble}</p></Note>}
          </div>
          <Figures node={n} />
          {n.slotList && <Slots list={n.slotList} />}
          {known.current && n.state !== "web" && n.keys.inference && (
            n.keys.admin ? (
              <Engine node={n} onStart={() => void act(api.nodeEngine(id, "start", false))} onAsk={setAsk} />
            ) : (
              <Part title="Engine">
                <div className="mt-3">
                  <Note actions={
                    <Button variant="outline" className={PILL} onClick={() => {
                      setOpen("admin");
                      window.setTimeout(() => connection.current?.scrollIntoView({ block: "start", behavior: "smooth" }), 0);
                    }}>
                      Add admin key
                    </Button>
                  }>
                    <p>This node writes replies, but it can&apos;t be configured from here: for that it needs an admin key.</p>
                  </Note>
                </div>
              </Part>
            )
          )}
          {n.state !== "web" && n.keys.inference && <Electricity node={id} />}
          {known.current && n.keys.admin && <Part title="Log"><div className="mt-3"><Log node={id} /></div></Part>}
          <div ref={connection} className="set-part">
            <Part title="Connection" description="How this server reaches the node.">
              <Connection node={n} open={open} setOpen={setOpen} onChange={async (c) => {
                put((await api.changeNode(id, c)).node);
                void refreshBoot();
              }} />
            </Part>
          </div>
          <Part title="Pause or remove" description="Running replies are finished first.">
            <PauseRow node={n} onPause={(paused) => void act(api.changeNode(id, { paused }))} />
            <RemoveRow node={n} onRemove={() => setAsk("remove")} />
          </Part>
          <div className="mt-6"><Changes node={id} /></div>
        </div>
      )}
      {n && <Confirm ask={ask} node={n} onClose={() => setAsk(null)} onYes={(what, now) => void yes(what, now)} />}
    </>
  );
}

/** What happens once the last reply is written. */
function Waiting({ node: n, onNow, onCancel }: { node: ComputeNode; onNow: (what: "stop" | "restart" | "remove") => void; onCancel: () => void }) {
  if (!n.after) return null;
  const [what, now] = { stop: ["The engine stops", "Stop now"], restart: ["The engine restarts", "Restart now"], remove: ["The node is removed", "Remove now"] }[n.after] as [string, string];
  return (
    <Note actions={
      <>
        <Button variant="ghost" className={cn(PILL, "text-muted-foreground")} onClick={onCancel}>Cancel</Button>
        <Button variant="outline" className={PILL} onClick={() => onNow(n.after!)}>{now}</Button>
      </>
    }>
      <p>{what} as soon as {n.ours === 1 ? "the last reply is" : `the ${n.ours} running replies are`} finished.</p>
      <small>Until then it takes no new ones.</small>
    </Note>
  );
}

function Figures({ node: n }: { node: ComputeNode }) {
  const m = n.machine;
  const writes = n.state !== "web";
  return (
    <dl className="node-facts set-card" data-wide>
      <Fact name="Replies">{writes ? running(n) : NONE}</Fact>
      <Fact name="Waiting">{writes ? (n.waiting ?? NONE) : NONE}</Fact>
      <Fact name="Speed" title="Of one reply">{writes ? speed(n) : NONE}</Fact>
      <Fact name="Hottest">{m?.hottest ? <>{Math.round(m.hottest.c)} °C<small> {m.hottest.part}</small></> : NONE}</Fact>
      <Fact name="Memory">{usedOf(m?.memory)}</Fact>
      <Fact name="Graphics memory">{usedOf(m?.gpuMemory)}</Fact>
      <Fact name="Graphics card">{m?.gpuPct == null ? NONE : <>{Math.round(m.gpuPct)}%{m.powerW !== null && <small>, {Math.round(m.powerW)} W</small>}</>}</Fact>
      <Fact name="Disk free">{m?.diskFree == null ? NONE : `${gigabytes(m.diskFree)} GB`}</Fact>
    </dl>
  );
}

/** Each slot of the engine: its size, how much of it is filled, and whether a reply has it. */
function Slots({ list }: { list: NonNullable<ComputeNode["slotList"]> }) {
  return (
    <Part title="Slots" description="Each is for one conversation. A free one keeps its last, so that it goes on quickly.">
      <ul className="node-slots">
        {list.map((s, i) => (
          <li key={i} data-busy={s.busy}>
            <span className="node-slot-size">{count(s.size)} tokens</span>
            <span className="node-slot-state"><i className="node-dot" data-tone={s.busy ? "good" : "off"} aria-hidden />{s.busy ? "In use" : "Free"}</span>
            <span className="node-slot-bar" aria-hidden><i style={{ width: `${(100 * s.filled) / s.size}%` }} /></span>
            <span className="node-slot-filled">{s.filled ? `${count(s.filled)} filled` : "Empty"}</span>
          </li>
        ))}
      </ul>
    </Part>
  );
}

function Engine({ node: n, onStart, onAsk }: { node: ComputeNode; onStart: () => void; onAsk: (a: Ask) => void }) {
  const id = useId();
  const [settings, setSettings] = useState<EngineSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => api.nodeSettings(n.id).then((s) => (setSettings(s), setError(null)), (err: Error) => setError(err.message)), [n.id]);
  // A start is when saved settings begin to count, or are rolled back.
  const { state } = n.engine;
  useEffect(() => {
    if (state !== null && state !== "starting") void load();
  }, [state, load]);
  const up = state === "ready";
  const down = state === "stopped" || state === "failed" || state === "tripped";
  const save = async (v: EngineSettings["active"]) => {
    try {
      setSettings(await api.saveNodeSettings(n.id, settings!.version, v));
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) await load(); // changed somewhere else: shown now, with what was typed here
      throw err;
    }
  };
  const list = (to: EngineSettings["active"]) => changesShown(settings!.active, to, settings!.schema);
  return (
    <Part title="Engine">
      <div className="mt-3">
        <Row
          id={`${id}-engine`}
          title={n.engine.name ? `${n.engine.name} ${n.engine.version ?? ""}`.trim() : "The program that runs the model"}
          description={n.models.length ? n.models.map((m) => m.name).join(", ") : "No model"}
        >
          <div className="flex shrink-0 gap-2">
            {down ? (
              <Button className={PILL} onClick={onStart}>Start</Button>
            ) : (
              <>
                <Button variant="outline" className={PILL} disabled={!up || !!n.after} onClick={() => onAsk("stop")}>Stop</Button>
                <Button variant="outline" className={PILL} disabled={!up || !!n.after} onClick={() => onAsk("restart")}>Restart</Button>
              </>
            )}
          </div>
        </Row>
      </div>
      {error && !settings && <Failed retry={() => void load()}>{error}</Failed>}
      {settings && (
        <>
          <div className="flex flex-col gap-3 not-empty:pb-2">
            {n.rolledBack && settings.failed && (
              <Note tone="bad">
                <p>The engine didn&apos;t start with the new settings, so the node went back to the last ones that worked.</p>
                <p>
                  {settings.failed.at && `${dateTimeLabel(settings.failed.at)}. `}
                  Tried: {list(settings.failed.settings) || "the same settings"}. The log says more.
                </p>
              </Note>
            )}
            {settings.pending && (
              <Note actions={<Button variant="outline" className={PILL} onClick={() => void save(settings.active).catch((err: Error) => setError(err.message))}>Discard</Button>}>
                <p>Saved for the next start of the engine</p>
                <p>{list(settings.pending)}</p>
              </Note>
            )}
          </div>
          <EngineOptions settings={settings} machine={up ? n.machine : null} onSave={save} onRestart={() => (down ? onStart() : onAsk("restart"))} />
        </>
      )}
    </Part>
  );
}

function PauseRow({ node: n, onPause }: { node: ComputeNode; onPause: (on: boolean) => void }) {
  const id = useId();
  return (
    <Row id={`${id}-pause`} title={n.paused ? "Paused" : "Pause"} description={n.paused ? "It takes no new replies. The engine keeps running." : "It takes no new replies until you resume it. The engine keeps running."}>
      <Button variant="outline" className={PILL} aria-describedby={`${id}-pause`} onClick={() => onPause(!n.paused)}>
        {n.paused ? "Resume" : "Pause"}
      </Button>
    </Row>
  );
}

function RemoveRow({ node: n, onRemove }: { node: ComputeNode; onRemove: () => void }) {
  const id = useId();
  return (
    <Row id={`${id}-remove`} title="Remove" description="This server forgets its address and keys. Nothing changes on the node itself.">
      <Button variant="outline" className={cn(PILL, "text-destructive hover:text-destructive")} aria-describedby={`${id}-remove`} disabled={n.after === "remove"} onClick={onRemove}>
        Remove
      </Button>
    </Row>
  );
}

function Confirm({ ask, node: n, onClose, onYes }: { ask: Ask; node: ComputeNode; onClose: () => void; onYes: (a: NonNullable<Ask>, now: boolean) => void }) {
  /** While it closes it goes on showing what it showed. */
  const last = useRef<NonNullable<Ask>>("restart");
  if (ask) last.current = ask;
  const what = last.current;
  const word = { stop: "Stop", restart: "Restart", remove: "Remove" }[what];
  const busy = n.ours > 0;
  const text: Record<NonNullable<Ask>, ReactNode> = {
    restart: "Loading the model takes a minute or two. Until then this node writes nothing.",
    stop: "The model is unloaded, and this node writes nothing until you start it again.",
    remove: "This server forgets its address and keys. Chats and usage stay.",
  };
  return (
    <AlertDialog open={ask !== null} onOpenChange={(o) => !o && onClose()}>
      <AlertDialogContent className="rounded-2xl sm:max-w-md">
        <AlertDialogHeader>
          <AlertDialogTitle>{what === "remove" ? `Remove ${nameOf(n)}?` : `${word} the engine?`}</AlertDialogTitle>
          <AlertDialogDescription>
            {busy && <>It&apos;s writing {replies(n.ours)}. {n.ours === 1 ? "It's" : "They're"} finished first, unless you {word.toLowerCase()} now. New ones go to other nodes, if there are any. </>}
            {text[what]}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className="rounded-full">Cancel</AlertDialogCancel>
          {busy && (
            <AlertDialogAction variant="outline" className="rounded-full text-destructive hover:text-destructive" onClick={() => onYes(what, true)}>
              {word} now
            </AlertDialogAction>
          )}
          <AlertDialogAction className={cn("rounded-full", what === "remove" && "bg-destructive-solid text-white hover:bg-destructive-solid/90")} onClick={() => onYes(what, false)}>
            {busy ? `${word} after ${n.ours === 1 ? "it" : "them"}` : word}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
