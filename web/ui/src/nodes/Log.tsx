// A node's log, live: the engine's own output or the node's. It follows the end until someone scrolls up.

import { api, type LogLine } from "@/lib/api";
import { RadioGroup } from "radix-ui";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

const MAX = 1000;
const SOURCES = [["engine", "Engine"], ["node", "Node"]] as const;
type Source = (typeof SOURCES)[number][0];

/** The node logs JSON; what matters of it in one line. */
function plain(text: string): string {
  if (!text.startsWith("{")) return text;
  try {
    const { time: _, level, msg, ...rest } = JSON.parse(text) as Record<string, unknown>;
    if (typeof msg !== "string") return text;
    const more = Object.entries(rest).map(([k, v]) => `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`).join(" ");
    return `${level === "INFO" || level === undefined ? "" : `${String(level)} `}${msg}${more ? ` ${more}` : ""}`;
  } catch {
    return text;
  }
}

export function Log({ node }: { node: string }) {
  const [source, setSource] = useState<Source>("engine");
  const [lines, setLines] = useState<LogLine[] | null>(null);
  const [lost, setLost] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  useEffect(() => {
    atEnd.current = true;
    let fresh: LogLine[] = [];
    let waiting = 0;
    // A new connection begins with the last lines again.
    let first = true;
    const show = () => {
      waiting = 0;
      const [add, over] = [fresh, first];
      [fresh, first] = [[], false];
      setLines((old) => [...(over ? [] : (old ?? [])), ...add].slice(-MAX));
    };
    const es = new EventSource(api.nodeLogUrl(node, source));
    es.onopen = () => {
      first = true;
      setLost(false);
      waiting ||= window.setTimeout(show, 150);
    };
    es.onmessage = (e) => {
      fresh.push(JSON.parse(e.data as string) as LogLine);
      waiting ||= window.setTimeout(show, 150);
    };
    es.onerror = () => setLost(true);
    return () => {
      es.close();
      window.clearTimeout(waiting);
    };
  }, [node, source]);
  useLayoutEffect(() => {
    if (atEnd.current && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [lines]);
  return (
    <>
      <div className="mb-2.5 flex min-h-8 items-center justify-between gap-3">
        <RadioGroup.Root value={source} onValueChange={(v) => (setLines(null), setSource(v as Source))} orientation="horizontal" aria-label="Whose log" className="node-tabs">
          {SOURCES.map(([id, label]) => <RadioGroup.Item key={id} value={id}>{label}</RadioGroup.Item>)}
        </RadioGroup.Root>
        <span role="status" className="text-[13px] text-muted-foreground">{lost ? "Not connected, trying again" : ""}</span>
      </div>
      <div
        ref={box}
        tabIndex={0}
        role="log"
        aria-label={source === "engine" ? "The engine's log" : "The node's log"}
        aria-live="off"
        className="node-log thin-scroll"
        onScroll={(e) => {
          const el = e.currentTarget;
          atEnd.current = el.scrollHeight - el.clientHeight - el.scrollTop < 24;
        }}
      >
        {lines?.map((l) => (
          <div key={l.seq}>
            <time>{new Date(l.time).toLocaleTimeString("en-GB")}</time>
            <span>{plain(l.text)}</span>
          </div>
        ))}
        {lines?.length === 0 && <p className="text-muted-foreground">Nothing here yet.</p>}
      </div>
    </>
  );
}
