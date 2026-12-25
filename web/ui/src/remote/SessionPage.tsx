// One session, followed live: the conversation, the state, and the box to answer it.

import { Conversation, ConversationContent, ConversationScrollButton } from "@/components/ai-elements/conversation";
import { Message, MessageActions } from "@/components/ai-elements/message";
import { HourglassIcon } from "@/components/icons/HourglassIcon";
import { SourcesContext } from "@/components/SourceChip";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { fileSize } from "@/files/model";
import { PanelHost } from "@/files/panel-host";
import { useStable } from "@/lib/use-stable";
import { useApp } from "@/state";
import { ChevronLeftIcon, RotateCwIcon, SkipForwardIcon, XIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { remote } from "./calls";
import { commandOf, OFF, withOff } from "./commands";
import { FilesPanel } from "./Files";
import { type Changed, changedBy, sameChanged } from "./finder";
import { topLevel } from "./flow";
import { byCall, panelTitle } from "./helpers";
import { HasHelpersContext, HelpersContext, type Helping } from "./HelperSteps";
import { closePanel, endPanel, openOne, tellPanel, usePanel, type View } from "./panel";
import { PicturesContext } from "./SeenPictures";
import { ProgramsPanel } from "./Programs";
import { type Answering, AnsweringContext } from "./Question";
import { ReplyBox } from "./ReplyBox";
import { type Attached, type Live, type Sent, type Turn, turnsOf, withWaits } from "./session";
import { StopSharing } from "./SessionMenu";
import { Strip } from "./Strip";
import { StateLine } from "./StateLine";
import { Thinks } from "./Thinks";
import { Bubble, Turns } from "./Turns";
import type { Entry, Item, Row } from "./types";
import { useLive } from "./use-live";
import { useNow } from "./use-now";
import { useSent } from "./use-sent";
import { sourcesOf } from "./web-items";
import { lastingExact } from "./words";

/** A short break of the connection isn't the end: only one of this length counts as offline. */
const AWAY_MS = 2000;
/** pi may have to stop first what runs in the old session. */
const RENEW_MS = 30_000;

/** Whether `on` has been so for a while. */
function useLasting(on: boolean, ms: number): boolean {
  const [lasting, setLasting] = useState(false);
  useEffect(() => {
    if (!on) return setLasting(false);
    const t = setTimeout(() => setLasting(true), ms);
    return () => clearTimeout(t);
  }, [on, ms]);
  return on && lasting;
}

/** `row`: null once it was taken off the list. `next`: one that was begun from this one with /new. Mounted anew for each session. */
export function SessionPage({ id, row, next }: { id: string; row: Row | null; next: string | null }) {
  const { navigate, notify } = useApp();
  const known = useRef(row);
  if (row) known.current = row;
  const where = known.current?.device.name ?? "that computer";

  const [ended, setEnded] = useState(false);
  const listed = !!row?.live;
  const away = useLasting(!listed, AWAY_MS);
  const { live, broken, trouble } = useLive(id, listed || (!away && !ended));
  const over = live.gone !== null && live.gone !== "lost" && !listed;
  useEffect(() => setEnded(over), [over]);
  const offline = away || over || row === null;

  // After /new the page goes along to the new session, once pi shares it.
  const [renews, setRenews] = useState(false);
  useEffect(() => {
    if (!renews) return;
    if (next) return navigate(`/code/${next}`, true);
    const t = setTimeout(() => setRenews(false), RENEW_MS);
    return () => clearTimeout(t);
  }, [renews, next, navigate]);

  const { items } = live;
  // The buttons for the panel are in the top bar (SessionHead).
  const { programs, helpers } = live;
  /** What is at work beside the conversation. The lists show the last one first, so the helpers are above the commands. */
  const beside = useMemo<readonly Entry[] | null>(() => (programs || helpers ? [...(programs ?? []), ...topLevel(helpers ?? [])] : null), [programs, helpers]);
  const { open: panel, one, helper, direct, ...some } = usePanel(id);
  /** What it shows, also while it slides closed. */
  const view = useRef<View>("files");
  if (panel) view.current = panel;
  useEffect(() => (offline ? void endPanel(id) : tellPanel(id, beside)), [id, offline, beside]);
  useEffect(() => () => void endPanel(id), [id]);
  const { sent: mine, send, drop } = useSent(id, items);
  const sent = useMemo(() => withWaits(mine, live.waits), [mine, live.waits]);
  const turns = useTurns(items);
  const sources = useSources(items);
  const changed = useChanged(items, known.current?.folder ?? "", panel === "files");

  // It opens at its end, at once. Later the view glides there when something is added.
  const [landed, setLanded] = useState(false);
  const there = items !== null;
  useEffect(() => {
    if (!there) return;
    const t = setTimeout(() => setLanded(true), 600);
    return () => clearTimeout(t);
  }, [there]);

  const commands = useMemo(() => withOff(live.commands), [live.commands]);
  const [asksOff, setAsksOff] = useState(false);
  /** Commands aren't messages: what they do is seen in pi's state, or said here. */
  const submit = useStable(async (text: string, files: readonly Attached[]) => {
    if (files.length) return send(text, files);
    // Also where pi's package doesn't take commands yet.
    if (text.trim() === `/${OFF.name}`) return setAsksOff(true);
    const c = commandOf(text, commands);
    if (!c) return send(text);
    const renews = c.kind === "pi" && c.name === "new";
    if (renews) setRenews(true);
    await remote.send(id, text).then(
      () => c.kind === "extension" && notify(`/${c.name} runs in pi.`),
      (err: Error) => {
        setRenews(false);
        notify(err.message);
        throw err;
      },
    );
  });

  const open = !offline && live.replies === true;
  const answerIt = useStable((item: string, a: { choice: number } | { text: string }) =>
    remote.answer(id, item, a).then(() => {}, (err: Error) => {
      notify(err.message);
      throw err;
    }),
  );
  const answering = useMemo<Answering>(() => ({ answer: open ? answerIt : null, where }), [open, answerIt, where]);
  const showHelper = useStable((one: string, helper?: string) => void openOne(id, one, helper));
  const helping = useMemo<Helping>(() => ({ session: id, byCall: byCall(helpers), still: offline || broken, open: offline ? null : showHelper }), [id, helpers, offline, broken, showHelper]);
  const interrupt = useStable(() => remote.interrupt(id).then(() => {}, (err: Error) => {
    notify(err.message);
    throw err;
  }));
  const stop = useStable(() => remote.stop(id).catch((err: Error) => {
    notify(err.message);
    throw err;
  }));

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {items === null ? (
        <Waiting where={where} trouble={trouble} />
      ) : (
        <Conversation resize={landed ? "smooth" : "instant"} className="remote-in" data-still={offline || broken || live.state === "idle" || undefined}>
          <ConversationContent scrollClassName="thin-scroll" className="mx-auto w-full max-w-[810px] gap-0 px-4 pt-6 pb-10 md:px-6">
            {live.more && <p className="pb-4 text-center text-[13px] text-muted-foreground">The beginning is only in pi: this session is too long to show all of it.</p>}
            {items.length === 0 && !sent.length && <p className="pt-[18vh] text-center text-[15px] text-muted-foreground">Nothing was said in this session yet.</p>}
            <SourcesContext.Provider value={sources}>
              <AnsweringContext.Provider value={answering}>
                <PicturesContext.Provider value={live.browse ? id : null}>
                  <HasHelpersContext.Provider value={live.agents}>
                    <HelpersContext.Provider value={helping}>
                      <Turns turns={turns} landed={landed} busy={live.state === "working"} />
                    </HelpersContext.Provider>
                  </HasHelpersContext.Provider>
                </PicturesContext.Provider>
              </AnsweringContext.Provider>
            </SourcesContext.Provider>
            {sent.map((m, i) => (
              <SentMessage
                key={m.key} m={m} waits={live.state === "idle" ? null : live.room ? "room" : "step"} onInterrupt={i === sent.length - 1 && open && live.interrupt ? interrupt : null}
                again={open ? () => (drop(m.key, true), send(m.text, m.files)) : null} onDrop={() => drop(m.key)}
              />
            ))}
            {!offline && !broken && <Works live={live} />}
          </ConversationContent>
          <ConversationScrollButton />
        </Conversation>
      )}
      <div className="mx-auto w-full max-w-[810px] px-3 pt-1 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:px-6">
        {offline && renews ? (
          <p role="status" className="remote-in flex h-14 items-center gap-3 px-2 text-[15px] text-muted-foreground">
            <span className="pending-dot shrink-0" aria-hidden />
            Starting a new session…
          </p>
        ) : offline ? (
          <Offline where={where} why={live.gone} onLeave={() => navigate("/code")} />
        ) : (
          items !== null && (
            <div className="remote-in flex flex-col gap-2.5">
              <StateLine live={live} broken={broken} />
              {/* false: the package from when replies needed a code. */}
              {live.replies === false ? (
                <p className="px-2 pb-2 text-[14px] leading-5 text-pretty text-muted-foreground">
                  To reply from here, update HIC on {where}: run the command in Settings &gt; API keys there again, then type /remote-control in pi.
                </p>
              ) : live.replies ? (
                <div>
                  <Strip id={id} list={beside ?? []} off={broken} onOpen={showHelper} />
                  <ReplyBox id={id} where={where} working={live.state === "working"} off={broken} commands={commands} files={live.files} onSend={submit} onStop={stop} />
                </div>
              ) : null}
            </div>
          )
        )}
      </div>
      {known.current && <StopSharing row={known.current} open={asksOff} onOpenChange={setAsksOff} />}
      <PanelHost open={panel !== null} label={view.current === "files" ? "Files" : panelTitle(some.helpers, some.commands)} onClose={closePanel}>
        {(compact) => view.current === "files"
          ? <FilesPanel id={id} folder={known.current?.folder ?? ""} changed={changed} off={broken || offline} compact={compact} onClose={closePanel} />
          : <ProgramsPanel id={id} list={beside ?? []} helpers={helpers} shown={one} inside={helper} direct={direct} off={broken || offline} compact={compact} onClose={closePanel} />}
      </PanelHost>
    </div>
  );
}

function useTurns(items: Item[] | null): Turn[] {
  const last = useRef<Turn[]>([]);
  return useMemo(() => (last.current = turnsOf(items ?? [], last.current)), [items]);
}

/** The files pi changed. Only looked for while somebody sees them. */
function useChanged(items: Item[] | null, folder: string, on: boolean): readonly Changed[] {
  const last = useRef<readonly Changed[]>([]);
  return useMemo(() => {
    if (!on || !items) return last.current;
    const now = changedBy(items, folder);
    return sameChanged(last.current, now) ? last.current : (last.current = now);
  }, [items, folder, on]);
}

/** A new map only when something was found or read. */
function useSources(items: Item[] | null) {
  const web = useRef<Item[]>([]);
  const now = (items ?? []).filter((i) => i.kind === "tool" && (i.tool === "search" || i.tool === "page"));
  if (now.length !== web.current.length || now.some((x, i) => x !== web.current[i])) web.current = now;
  const list = web.current;
  return useMemo(() => sourcesOf(list), [list]);
}

/** What moves while pi works. */
function Works({ live }: { live: Live }) {
  if (live.state !== "working") return null;
  return live.room ? <MakesRoom since={live.since} /> : <Thinks items={live.items} />;
}

/** While pi summarizes the conversation, which can take a minute or more: a line like those of its steps. */
function MakesRoom({ since }: { since: number | null }) {
  const now = useNow(1000);
  return (
    <p className="remote-in flex min-w-0 items-center gap-1.5 py-1 text-[14px] leading-5 text-muted-foreground" role="status">
      <HourglassIcon className="size-3.5 shrink-0" />
      <span className="shimmer-text min-w-0 truncate">Summarizing the conversation to make room</span>
      {since !== null && <span className="shrink-0 pl-1.5 tabular-nums" aria-hidden>{lastingExact(now - since)}</span>}
    </p>
  );
}

function Waiting({ where, trouble }: { where: string; trouble: string | null }) {
  if (trouble) return <p role="alert" className="remote-in m-auto max-w-sm p-6 text-center text-[15px] leading-6 text-pretty text-muted-foreground">{trouble}</p>;
  return (
    <div className="flex flex-1 items-center justify-center p-6">
      <p className="remote-late flex items-center gap-3 text-[15px] text-muted-foreground" role="status">
        <span className="pending-dot shrink-0" aria-hidden />
        Getting it from {where}…
      </p>
    </div>
  );
}

/** Under a message that waits: for what, and on the last one a button to have it read now. Without a mouse that is always there. */
function Waits({ on, onInterrupt }: { on: "room" | "step"; onInterrupt: (() => Promise<void>) | null }) {
  const [asked, setAsked] = useState(false);
  // By then pi has read it, or goes on with one that came before it.
  if (asked) return <span className="shimmer-text">Interrupting</span>;
  return (
    <>
      {on === "step" && onInterrupt && (
        <Button
          variant="ghost" size="sm" title="Stop this step, so that pi reads it now"
          className="h-7 rounded-full px-2.5 text-[13px] text-foreground opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
          onClick={() => (setAsked(true), void onInterrupt().then(() => setTimeout(() => setAsked(false), 3000), () => setAsked(false)))}
        >
          <SkipForwardIcon className="!size-3.5" aria-hidden />
          Interrupt
        </Button>
      )}
      <span className="remote-in">{on === "room" ? "pi reads it once it has made room" : "Waiting for this step to end"}</span>
    </>
  );
}

/** A message from here, until pi has read it. `waits`: what pi does until then. */
function SentMessage({ m, waits, onInterrupt, again, onDrop }: { m: Sent; waits: "room" | "step" | null; onInterrupt: (() => Promise<void>) | null; again: (() => void) | null; onDrop: () => void }) {
  return (
    <Message from="user" className="remote-in pt-2 pb-0">
      <Bubble
        text={m.text} cut={m.cut} pictures={m.files?.filter((f) => f.picture)} files={m.files?.filter((f) => !f.picture).map((f) => ({ name: f.name, line: f.size ? fileSize(f.size) : "Attached" }))}
        className={cn("transition-opacity duration-300", (m.state === "sending" || m.state === "failed") && "opacity-60")}
      />
      {/* As high as the row under a message that arrived. */}
      <MessageActions className="min-h-7 max-w-full justify-end px-1 text-[13px] leading-5 text-muted-foreground">
        {m.state === "failed" ? (
          <>
            <span className="min-w-0 text-destructive" role="alert">{m.why}</span>
            {again && (
              <Button variant="ghost" size="sm" className="h-7 rounded-full px-2.5 text-[13px] text-foreground" onClick={again}>
                <RotateCwIcon className="!size-3.5" aria-hidden />
                Send again
              </Button>
            )}
            <Button variant="ghost" size="icon-sm" className="size-7 rounded-full text-muted-foreground" aria-label="Take it away" onClick={onDrop}>
              <XIcon className="!size-3.5" aria-hidden />
            </Button>
          </>
        ) : m.state === "sending" && m.files ? (
          <span className="remote-late tabular-nums" role="status">{(m.part ?? 0) < 1 ? `Sending, ${Math.floor((m.part ?? 0) * 100)}%` : "pi is fetching the files"}</span>
        ) : (
          m.state === "there" && waits && <Waits on={waits} onInterrupt={onInterrupt} />
        )}
      </MessageActions>
    </Message>
  );
}

/** It went offline while it was open. What is on the page can still be read, but nothing can be done with it. */
function Offline({ where, why, onLeave }: { where: string; why: Live["gone"]; onLeave: () => void }) {
  const text = why === "off" ? "This session isn't shared any more." : why === "closed" ? `pi was closed on ${where}.` : why === "removed" ? "This session was removed." : `The connection to ${where} is gone.`;
  return (
    <div role="status" className="remote-in flex flex-wrap items-center gap-x-4 gap-y-3 rounded-[28px] border bg-card py-2 pr-2 pl-5">
      <div className="min-w-0 flex-1 basis-56 py-1.5 text-[15px] leading-6">
        {text} {why === "lost" || !why ? <span className="text-muted-foreground">It goes on here once pi is back.</span> : null}
      </div>
      <Button variant="outline" className="rounded-full bg-card max-sm:mb-1 max-sm:-ml-2" onClick={onLeave}>
        <ChevronLeftIcon aria-hidden />
        All sessions
      </Button>
    </div>
  );
}
