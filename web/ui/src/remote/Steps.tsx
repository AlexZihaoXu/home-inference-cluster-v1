// One step of pi, in the look of the web chat's steps (WebSteps.tsx). Web searches and pages are drawn by those themselves.

import { BellIcon } from "@/components/icons/BellIcon";
import { ClockIcon } from "@/components/icons/ClockIcon";
import { FlowIcon } from "@/components/icons/FlowIcon";
import { FolderTreeIcon } from "@/components/icons/FolderTreeIcon";
import { HelperIcon } from "@/components/icons/HelperIcon";
import { ScanTextIcon } from "@/components/icons/ScanTextIcon";
import { WritingIcon } from "@/components/icons/WritingIcon";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { CAP, FOLD, ROW, RowChevron, StepLine } from "@/components/WebSteps";
import { Changes } from "@/files/Changes";
import "@/files/files.css";
import { seconds } from "@/lib/timeline";
import { cn } from "@/lib/utils";
import { BellOffIcon, BookOpenIcon, CheckIcon, EyeIcon, FilePenIcon, FileSearchIcon, FileTextIcon, GaugeIcon, GlobeIcon, LibraryIcon, ListTodoIcon, LoaderCircleIcon, MergeIcon, MessageCircleQuestionMarkIcon, MessageSquareIcon, MessageSquareReplyIcon, MessageSquareTextIcon, SearchIcon, TerminalIcon, TriangleAlertIcon, WrenchIcon } from "lucide-react";
import { createContext, memo, type ReactNode, useContext, useEffect, useMemo, useRef, useState } from "react";
import { flowVerb } from "./flow";
import { askedWords, SKILL, VERBS } from "./helpers";
import { Draft, Output } from "./Output";
import type { Tool, ToolItem } from "./types";
import { webStep } from "./web-items";
import { artifactWords, jobStep, messageStep, notifyWords, pathParts, skillOf, skillWords, todoWords, wasNotSent } from "./words";

/** Our own tool that tells pi what a command in the background writes. */
const MONITOR: [string, string, string] = ["Beginning to watch", "Watching", "Couldn't watch"];
const isMonitor = (item: ToolItem) => item.tool === "other" && item.name === "monitor";
/** And the one for the artifacts in HIC. */
const isArtifact = (item: ToolItem) => item.tool === "other" && item.name === "artifact";
/** And the two for notifications. */
const isNotify = (item: ToolItem) => item.tool === "other" && item.name === "notify";
const isNotifySettings = (item: ToolItem) => item.tool === "other" && item.name === "notification_settings";
/** And its to-do list. */
const isTodo = (item: ToolItem) => item.tool === "other" && item.name === "todo_write";
const ASKS: Record<Asks, [string, string, string]> = { agent: [askedWords("running"), askedWords("done"), askedWords("failed")], workflow: [flowVerb("running"), flowVerb("done"), flowVerb("failed")] };
const PATHS: ReadonlySet<Tool> = new Set(["read", "edit", "write", "list"]);

/** Reading a skill, or a file that comes with it. */
const skillIn = (item: ToolItem) => (item.tool === "read" ? skillOf(item.what ?? "") : null);
/** What each skill of this pi is for, by its name. */
export const SkillsContext = createContext<ReadonlyMap<string, string>>(new Map());

/** The steps that wait for a reply of a helper (session.ts). */
export const AsksContext = createContext<ReadonlySet<string>>(new Set());

/** A command that runs this long shows what it writes; one that is done goes on showing it this long. */
const OPENS_MS = 500;
const CLOSES_MS = 900;
/** Longer ones don't fit on a line, on most screens. */
const LONG = 48;
const int = (n: number) => n.toLocaleString("en-US");

/** It gives a task to a helper, or several to a workflow, of which nothing more is known (HelperSteps.tsx, FlowSteps.tsx). */
type Asks = "agent" | "workflow";
export const ToolLine = memo(function ToolLine({ item, fresh, asks }: { item: ToolItem; fresh: boolean; asks?: Asks }) {
  if (isTodo(item)) return <TodoLine item={item} />;
  return item.tool === "search" || item.tool === "page" ? <WebLine item={item} fresh={fresh} /> : <Line item={item} fresh={fresh} asks={asks} />;
});

function WebLine({ item, fresh }: { item: ToolItem; fresh: boolean }) {
  return <StepLine step={useMemo(() => webStep(item), [item])} live={fresh} />;
}

/** What it's about stands in the list itself (TodoStrip.tsx): here only what changed. */
function TodoLine({ item }: { item: ToolItem }) {
  const { verb, about } = todoWords(item);
  const Icon = item.state === "error" ? TriangleAlertIcon : ListTodoIcon;
  return (
    <div className={cn(ROW, "hover:text-muted-foreground")}>
      <Icon className="size-3.5 shrink-0" aria-hidden />
      <span className="flex min-w-0 items-baseline gap-1.5">
        <span className={cn("shrink-0", item.state === "running" && "shimmer-text")}>{about ? `${verb}:` : verb}</span>
        {about && <span className="min-w-0 truncate" title={about}>{about}</span>}
      </span>
    </div>
  );
}

/** What pi or a helper does. While it's `on`, it moves like that. `fresh`: it began just now. */
export function ToolIcon({ tool, on, fresh, className: cls }: { tool: Tool; on: boolean; fresh: boolean; className?: string }) {
  const [appears] = useState(fresh);
  switch (tool) {
    case "run": return on ? <LoaderCircleIcon className={cn(cls, "animate-spin motion-reduce:animate-none")} aria-hidden /> : <TerminalIcon className={cls} aria-hidden />;
    case "read": return on ? <ScanTextIcon on className={cls} /> : <FileTextIcon className={cls} aria-hidden />;
    case "edit": case "write": return on ? <WritingIcon on className={cls} /> : <FilePenIcon className={cls} aria-hidden />;
    case "list": return <FolderTreeIcon draws={appears} className={cls} />;
    case "find": return <FileSearchIcon className={cn(cls, on && "searching")} aria-hidden />;
    case "search": return <SearchIcon className={cn(cls, on && "searching")} aria-hidden />;
    case "page": return on ? <ScanTextIcon on className={cls} /> : <GlobeIcon className={cls} aria-hidden />;
    default: return on ? <LoaderCircleIcon className={cn(cls, "animate-spin motion-reduce:animate-none")} aria-hidden /> : <WrenchIcon className={cls} aria-hidden />;
  }
}

function Icon({ item, fresh, asks }: { item: ToolItem; fresh: boolean; asks?: Asks }) {
  const cls = "size-3.5 shrink-0";
  if (item.state === "error") return <TriangleAlertIcon className={cls} aria-hidden />;
  const on = item.state === "running";
  if (item.writing && item.tool !== "other") return <WritingIcon on className={cls} />;
  if (asks) return asks === "workflow" ? <FlowIcon on={on} className={cls} /> : <HelperIcon on={on} className={cls} />;
  if (isMonitor(item)) return <EyeIcon className={cls} aria-hidden />;
  if (isArtifact(item)) return <LibraryIcon className={cn(cls, on && "searching")} aria-hidden />;
  if (isNotify(item)) return wasNotSent(item) ? <BellOffIcon className={cls} aria-hidden /> : <BellIcon on={on} className={cls} />;
  if (isNotifySettings(item)) return <BellIcon className={cls} />;
  const message = messageStep(item);
  if (message) return <MessageIcon does={message.does} className={cls} />;
  if (jobStep(item)) return <JobIcon item={item} on={on} className={cls} />;
  if (!on && skillIn(item)) return <BookOpenIcon className={cls} aria-hidden />;
  return <ToolIcon tool={item.tool} on={on} fresh={fresh} className={cls} />;
}

/** Of a scheduled job: the clock, how much room there is, and what becomes of a run. */
function JobIcon({ item: { name, what }, on, className }: { item: ToolItem; on: boolean; className: string }) {
  if (name === "run_context" || name === "job_context") return <GaugeIcon className={className} aria-hidden />;
  if (name === "schedule" || on) return <ClockIcon on={on} className={className} />;
  const Ended = what === "merge" ? MergeIcon : what === "report" ? MessageSquareIcon : CheckIcon;
  return <Ended className={className} aria-hidden />;
}

/** Of a message to another agent: a question, a reply, or neither. */
function MessageIcon({ does, className }: { does: string; className: string }) {
  const Kind = does === "ask" ? MessageCircleQuestionMarkIcon : does === "reply" ? MessageSquareReplyIcon : MessageSquareTextIcon;
  return <Kind className={className} aria-hidden />;
}

export function What({ item, asks }: { item: ToolItem; asks?: Asks }): ReactNode {
  const artifact = isArtifact(item) ? artifactWords(item.what ?? "") : null;
  const job = jobStep(item) ?? messageStep(item);
  const what = artifact?.about ?? job?.about ?? item.what ?? "";
  if (item.tool === "run" || isMonitor(item)) return <span className="min-w-0 truncate font-mono text-13">{what.trimStart().split("\n")[0]}</span>;
  const skill = skillIn(item);
  if (skill) return <span className="min-w-0 truncate" title={what}>{skillWords(skill)}</span>;
  if (artifact ? artifact.path : PATHS.has(item.tool)) {
    // What is cut off is the folder, not the file's name.
    const { dir, name } = pathParts(what);
    return (
      <span className="flex min-w-0 items-baseline">
        {dir && <span className="min-w-0 truncate">{dir}</span>}
        <span className={cn("max-w-full truncate", dir ? "shrink-0" : "min-w-0")}>{name}</span>
      </span>
    );
  }
  return <span className="min-w-0 truncate">{item.tool === "other" && !artifact && !job && !asks && !isNotify(item) ? [item.name, what].filter(Boolean).join(" ") : what}</span>;
}

/** What the model wrote stays for as long as its box takes to close: then the step is as it always was. A file or a change waits with
 * how it ended until then; a command shows at once what it says. */
function useWritten(item: ToolItem): { out: string; cut?: boolean; draft: boolean } {
  const [kept, setKept] = useState<{ out: string; cut?: boolean } | null>(null);
  const out = item.out ?? "";
  if (item.writing && out && out !== kept?.out) setKept({ out, cut: item.cut });
  useEffect(() => {
    if (item.writing || !kept) return;
    const t = setTimeout(() => setKept(null), CLOSES_MS + 400);
    return () => clearTimeout(t);
  }, [item.writing, kept]);
  if (item.writing || !kept || (out && (item.tool === "run" || item.state === "error"))) return { out, cut: item.cut, draft: !!item.writing };
  return { ...kept, draft: true };
}

function Line({ item, fresh, asks }: { item: ToolItem; fresh: boolean; asks?: Asks }) {
  const running = item.state === "running";
  const tool = item.tool as keyof typeof VERBS;
  const artifact = isArtifact(item) ? artifactWords(item.what ?? "") : null;
  const notice = isNotify(item) || isNotifySettings(item) ? notifyWords(item) : null;
  const job = jobStep(item) ?? messageStep(item);
  const waits = useContext(AsksContext).has(item.id) || !!item.waits;
  const skill = skillIn(item);
  const about = useContext(SkillsContext).get((skill && !skill.file && skill.name) || "");
  // A command that is still being written doesn't run yet.
  const verb = item.writing && tool === "run" ? (item.what ? "Writing" : "Writing a command") : item.writing && asks === "workflow" ? "Writing a workflow" : (artifact ? artifact.words : job ? job.words : isMonitor(item) ? MONITOR : notice ? notice : asks ? ASKS[asks] : skill ? SKILL : VERBS[tool])[running ? 0 : item.state === "error" ? 2 : 1];
  const what = artifact ? artifact.about : job ? job.about : item.what || (tool === "other" && !asks && !notice ? item.name : "");
  const { out, cut, draft } = useWritten(item);
  const long = !!item.what && (item.what.length > LONG || item.what.includes("\n"));
  // The line says a path already: it opens for what is in there.
  const path = PATHS.has(tool);
  const opens = !!out.trim() || (long && !path) || item.lines !== undefined;
  const took = tool === "run" && !running && item.ms != null && item.ms >= 1000 ? seconds(item.ms) : null;

  // What a command writes is seen while it runs, and folds away once it's done, unless the reader opened or closed it.
  // The same goes for what the model writes: a file, a change, a long command.
  const shows = running && (item.writing ? out.includes("\n") : tool === "run" && !!item.out?.trim());
  const [open, setOpen] = useState(shows && !fresh);
  const touched = useRef(false);
  useEffect(() => {
    if (touched.current) return;
    if (!shows && !open) return;
    const t = setTimeout(() => setOpen(shows), shows ? OPENS_MS : CLOSES_MS);
    return () => clearTimeout(t);
  }, [shows]); // eslint-disable-line react-hooks/exhaustive-deps

  const line = (
    <>
      <Icon item={item} fresh={fresh} asks={asks} />
      <span className="flex min-w-0 items-baseline gap-1.5">
        <span className={cn("shrink-0", running && "shimmer-text")}>{what ? `${verb}:` : verb}</span>
        {what && <What item={item} asks={asks} />}
        <Changes added={item.add} removed={item.del} className="shrink-0" />
        {waits && <span className="remote-in shrink-0 pl-1 text-13">waiting for a reply</span>}
        {took && <span className="shrink-0 pl-1 text-13 tabular-nums">{took}</span>}
      </span>
    </>
  );
  if (!opens) return <div className={cn(ROW, "hover:text-muted-foreground")}>{line}</div>;
  return (
    <Collapsible
      open={open}
      onOpenChange={(o) => {
        touched.current = true;
        setOpen(o);
      }}
      className="not-prose min-w-0"
    >
      <CollapsibleTrigger className={ROW}>
        {line}
        <RowChevron />
      </CollapsibleTrigger>
      <CollapsibleContent className={FOLD}>
        {tool === "run" || out.trim() ? (
          <div className="pt-1.5 pb-2">
            {draft ? <Draft text={out} cut={cut} diff={tool === "edit"} done={!item.writing} />
              : <Output text={out} cut={cut} live={running} command={long && !path ? item.what : undefined} diff={tool === "edit" && item.state !== "error"} added={tool === "write" && item.state !== "error"} />}
          </div>
        ) : (
          <div className={cn("pt-1 pb-1", CAP)}>
            <div className="ml-[7px] border-l-2 border-border pl-4 text-13 text-muted-foreground">
              {long && <p className={cn("break-words whitespace-pre-wrap", path && "sm:hidden")}>{item.what}</p>}
              {about && <p className="pb-1 break-words">{about}</p>}
              {item.lines !== undefined && <p>{item.lines === 1 ? "1 line" : `${int(item.lines)} lines`}</p>}
            </div>
          </div>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}
