// Tool steps in an answer ("Searched: …", "Read: …"), one small collapsible line each, and the
// sources under the answer (one line, "3 sources", that opens to the list). Links open in a new tab without a referrer or opener.

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import type { FileStepView, Source, Step } from "@/lib/api";
import { Changes } from "@/files/Changes";
import { fileSize } from "@/files/model";
import { hostOf } from "@/lib/steps";
import type { SummaryPart } from "@/lib/timeline";
import { BrainIcon } from "./icons/BrainIcon";
import { FolderTreeIcon } from "./icons/FolderTreeIcon";
import { ScanTextIcon } from "./icons/ScanTextIcon";
import { WritingIcon } from "./icons/WritingIcon";
import { SiteIcon } from "./SourceChip";
import { cn } from "@/lib/utils";
import { ChevronRightIcon, CircleSlashIcon, FilePenIcon, FileTextIcon, FolderIcon, GlobeIcon, ListIcon, LoaderCircleIcon, SearchIcon, Trash2Icon, TriangleAlertIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

const int = (n: number) => Math.round(n).toLocaleString("en-US");

/**
 * One row in a reply's step list: thinking ("Thought for 2 s"), a step ("Searched: …"), the folded
 * summary and "3 sources". Same size, height and left edge everywhere, so the rows line up.
 */
export const ROW =
  "group/row flex max-w-full min-w-0 items-center gap-1.5 py-0.5 text-left text-[14px] leading-5 text-muted-foreground transition-colors hover:text-foreground";
/** The chevron at the end of a row; points down while open. */
export function RowChevron({ open }: { open?: boolean }) {
  return (
    <ChevronRightIcon
      className={cn("fold-chevron size-3.5 shrink-0", open === undefined ? "group-data-[state=open]/row:rotate-90" : open && "rotate-90")}
      aria-hidden
    />
  );
}
/**
 * Height and opacity animation for opening and closing a row's content (index.css, none with reduced
 * motion). Spacing goes inside the content as padding, never as margins, so its height doesn't snap.
 */
export const FOLD = "fold";
/** Opened content's height cap (80% of the window, scrolls inside; see .fold-cap in index.css). */
export const CAP = "fold-cap";

function ExternalLink({ href, className, children }: { href: string; className?: string; children: ReactNode }) {
  if (!/^https?:\/\//i.test(href)) return <span className={className}>{children}</span>;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={className}>
      {children}
    </a>
  );
}

function label(step: Step): { verb: string; what: string } {
  const v = step.view;
  if (step.name === "web_search") {
    const q = v?.kind === "search" ? v.query : String(step.args.query ?? "");
    const verb = step.skipped ? "Skipped" : step.status === "running" ? "Searching" : step.status === "error" ? "Search failed" : "Searched";
    return { verb, what: q };
  }
  if (step.name === "open_page") {
    const url = v?.kind === "page" ? (v.finalUrl ?? v.url) : String(step.args.url ?? "");
    const verb = step.skipped ? "Skipped" : step.status === "running" ? "Reading" : step.status === "error" ? "Couldn't read" : "Read";
    return { verb, what: hostOf(url) };
  }
  const file = fileVerbs(step);
  if (file) {
    const verb = step.skipped ? "Skipped" : step.status === "running" ? file[0] : step.status === "error" ? (v ? file[2] : "Not finished") : file[1];
    return { verb, what: v?.kind === "file" ? v.path : String(step.args.path ?? "") };
  }
  return { verb: step.skipped ? "Skipped" : step.status === "running" ? "Running" : "Ran", what: step.name };
}

/** A file step: while it runs, done, and when it didn't work. */
function fileVerbs(step: Step): [string, string, string] | null {
  switch (step.name) {
    case "write": return ["Writing", step.view?.kind === "file" && step.view.created === false ? "Rewrote" : "Created", "Couldn't write"];
    case "edit": return ["Editing", "Edited", "Couldn't edit"];
    case "read": return ["Reading", "Read", "Couldn't read"];
    case "ls": return ["Listing files", "Listed files", "Couldn't list files"];
    case "delete": return ["Asking to delete", "Asked to delete", "Couldn't ask to delete"];
    default: return null;
  }
}
const FILE_ICONS: Record<FileStepView["op"], typeof GlobeIcon> = { write: FilePenIcon, edit: FilePenIcon, read: FileTextIcon, ls: FolderIcon, delete: Trash2Icon };
const some = (n: number, one: string, many: string) => `${int(n)} ${n === 1 ? one : many}`;

function FileDetails({ v }: { v: FileStepView }) {
  if (v.error) return <p className="break-words">{v.error}</p>;
  const parts = [v.edits ? some(v.edits, "change", "changes") : null, v.lines !== undefined ? some(v.lines, "line", "lines") : null, v.size !== undefined ? fileSize(v.size) : null].filter(Boolean);
  return <p>{v.op === "delete" ? "It stays until you say so." : parts.join(" · ") || "Done."}</p>;
}

/** A page that couldn't be read, in plain words. */
export function pageProblem(error: string): string {
  if (/not from search results/i.test(error)) return "Not opened: this link wasn't in the search results.";
  if (/timed? ?out|timeout/i.test(error)) return "Not read: the page took too long to answer.";
  if (/too (large|big)|size/i.test(error)) return "Not read: the page is too large.";
  if (/\b(401|403)\b|forbidden|blocked|denied/i.test(error)) return "Not read: the site refused the request.";
  if (/\b404\b|not found/i.test(error)) return "Not read: the page wasn't found.";
  return `Not read: ${error.replace(/\.$/, "")}.`;
}

function StepDetails({ step }: { step: Step }) {
  const v = step.view;
  if (step.skipped) return <p>Not run: this reply had used all its steps.</p>;
  if (!v) return <p>{step.status === "running" ? "Working…" : fileVerbs(step) ? "Stopped before it was finished, so nothing was changed." : "No details."}</p>;
  if (v.kind === "file") return <FileDetails v={v} />;
  if (v.error) {
    if (v.kind === "search") return <p className="break-words">{`The search didn't work: ${v.error}.`}</p>;
    return (
      <div className="min-w-0 space-y-0.5">
        <p className="break-words">{pageProblem(v.error)}</p>
        <span className="block truncate text-[12px]">{v.url}</span>
      </div>
    );
  }
  if (v.kind === "search") {
    if (v.results.length === 0) return <p>No results.</p>;
    return (
      <ol className="space-y-1.5">
        {v.results.map((r) => (
          <li key={r.url} className="min-w-0">
            <ExternalLink href={r.url} className="block truncate text-foreground underline-offset-2 hover:underline">
              {r.title}
            </ExternalLink>
            <span className="block truncate text-[12px]">
              {hostOf(r.url)}
              {r.published ? ` · ${r.published}` : ""}
            </span>
          </li>
        ))}
      </ol>
    );
  }
  const url = v.finalUrl ?? v.url;
  return (
    <div className="min-w-0 space-y-0.5">
      <ExternalLink href={url} className="block truncate text-foreground underline-offset-2 hover:underline">
        {v.title || url}
      </ExternalLink>
      <span className="block truncate text-[12px]">{url}</span>
      {v.chars !== undefined && (
        <span className="block text-[12px]">
          {int(v.chars)} characters{v.cut ? `, cut to the first 20,000` : ""}
        </span>
      )}
    </div>
  );
}

/** `live`: its reply is being written right now. */
export function StepLine({ step, live }: { step: Step; live?: boolean }) {
  const [appears] = useState(!!live);
  const lists = step.name === "ls" && !step.skipped && step.status !== "error";
  const { verb, what } = label(step);
  const running = step.status === "running";
  // What it does right now, as a moving icon.
  const searching = running && step.name === "web_search";
  const reading = running && (step.name === "open_page" || step.name === "read");
  const writing = running && (step.name === "write" || step.name === "edit");
  const Icon = step.name === "web_search" && (searching || (!step.skipped && step.status !== "error"))
    ? SearchIcon
    : running
      ? LoaderCircleIcon
      : step.skipped
        ? CircleSlashIcon
        : step.status === "error"
          ? TriangleAlertIcon
          : (FILE_ICONS[step.name as FileStepView["op"]] ?? GlobeIcon);
  return (
    <Collapsible className="not-prose min-w-0">
      <CollapsibleTrigger disabled={running} className={cn(ROW, "disabled:hover:text-muted-foreground")}>
        {writing ? <WritingIcon on className="size-3.5 shrink-0" /> : reading ? <ScanTextIcon on className="size-3.5 shrink-0" /> : lists ? <FolderTreeIcon draws={appears} className="size-3.5 shrink-0" /> : <Icon className={cn("size-3.5 shrink-0", searching ? "searching" : running && "animate-spin")} aria-hidden />}
        <span className={cn("shrink-0", running && "shimmer-text")}>{what ? `${verb}:` : verb}</span>
        <span className="min-w-0 truncate">{what}</span>
        {step.view?.kind === "file" && <Changes added={step.view.added} removed={step.view.removed} className="shrink-0" />}
        {!running && <RowChevron />}
      </CollapsibleTrigger>
      <CollapsibleContent className={FOLD}>
        <div className={cn("pt-1 pb-1", CAP)}>
          <div className="ml-[7px] border-l-2 border-border pl-4 text-[13px] text-muted-foreground">
            <StepDetails step={step} />
          </div>
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

const PART_ICONS: Record<SummaryPart["kind"], (p: { className: string }) => ReactNode> = {
  thought: (p) => <BrainIcon {...p} />, search: (p) => <SearchIcon {...p} />, page: (p) => <GlobeIcon {...p} />, file: (p) => <FilePenIcon {...p} />, step: (p) => <ListIcon {...p} />,
};
/** What a finished reply did, in one line. */
export function SummaryLine({ parts }: { parts: SummaryPart[] }) {
  return (
    <span className="mr-0.5 flex min-w-0 items-center gap-3.5 overflow-hidden whitespace-nowrap">
      {parts.map(({ kind, text }) => (
        <span key={kind} className="inline-flex items-center gap-1.5">
          {PART_ICONS[kind]({ className: "size-3.5 shrink-0" })}
          {text}
        </span>
      ))}
    </span>
  );
}

/** The sources under an answer: one row ("3 sources"), opening to the list. Always closed at first. */
export function SourceList({ sources }: { sources: Source[] }) {
  if (sources.length === 0) return null;
  return (
    <Collapsible className="not-prose mt-3 min-w-0">
      <CollapsibleTrigger className={ROW}>
        <span>{sources.length === 1 ? "1 source" : `${sources.length} sources`}</span>
        <RowChevron />
      </CollapsibleTrigger>
      <CollapsibleContent className={FOLD}>
        <ol className={cn("flex min-w-0 flex-col gap-1 pt-1 pb-0.5 text-[14px]", CAP)}>
          {sources.map((s, i) => (
            <li key={s.url} className="flex min-w-0 items-baseline gap-2">
              <span className="w-4 shrink-0 text-right text-[12px] text-muted-foreground tabular-nums">{i + 1}.</span>
              <SiteIcon url={s.url} className="self-center" />
              <ExternalLink href={s.url} className="min-w-0 truncate underline-offset-2 hover:underline">
                {s.title || hostOf(s.url)}
              </ExternalLink>
              <span className="hidden shrink-0 text-[12px] text-muted-foreground sm:inline">{hostOf(s.url)}</span>
            </li>
          ))}
        </ol>
      </CollapsibleContent>
    </Collapsible>
  );
}
