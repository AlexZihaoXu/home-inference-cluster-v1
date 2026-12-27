// Tool steps in an answer ("Searched: …", "Read: …"), one small collapsible line each, and the
// sources under the answer (one line, "3 sources", that opens to the list). Links open in a new tab without a referrer or opener.

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import type { ArtifactStepView, FileStepView, PlacesStepView, Source, Step } from "@/lib/api";
import { Changes } from "@/files/Changes";
import { fileSize } from "@/files/model";
import { hostOf } from "@/lib/steps";
import { stepKind, type SummaryPart } from "@/lib/timeline";
import { useLiveFold } from "@/lib/use-live-fold";
import { ChatsDetails } from "./ChatSearch";
import { BrainIcon } from "./icons/BrainIcon";
import { codeOf, PythonDetails } from "./PythonStep";
import { SiteIcon } from "./SourceChip";
import { StepIcon, wordsOf } from "./step-looks";
import { cn } from "@/lib/utils";
import { ChevronRightIcon, CodeXmlIcon, FilePenIcon, GlobeIcon, LibraryIcon, ListIcon, MessagesSquareIcon, SearchIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

const int = (n: number) => Math.round(n).toLocaleString("en-US");

/**
 * One row in a reply's step list: thinking ("Thought for 2 s"), a step ("Searched: …"), the folded
 * summary and "3 sources". Same size, height and left edge everywhere, so the rows line up.
 */
export const ROW =
  "group/row flex max-w-full min-w-0 items-center gap-1.5 py-0.5 text-left text-14 leading-5 text-muted-foreground transition-colors hover:text-foreground";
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

const some = (n: number, one: string, many: string) => `${int(n)} ${n === 1 ? one : many}`;

function FileDetails({ v }: { v: FileStepView }) {
  if (v.error) return <p className="break-words">{v.error}</p>;
  const parts = [v.edits ? some(v.edits, "change", "changes") : null, v.lines !== undefined && !v.note ? some(v.lines, "line", "lines") : null, v.size !== undefined ? fileSize(v.size) : null].filter(Boolean);
  if (v.op === "delete") return <p>{v.folder ? `With ${some(v.folder, "file", "files")} in it. ` : ""}It stays until you say so.</p>;
  return (
    <>
      <p>{v.note ?? (parts.join(", ") || "Done.")}</p>
      {!!v.pictures?.length && (
        <div className="flex flex-wrap gap-2 pt-1.5 pb-0.5">
          {v.pictures.map((id) => <img key={id} src={`/api/attachments/${id}`} alt="What the model saw" loading="lazy" className="h-32 max-w-full rounded-lg border bg-white object-contain" />)}
        </div>
      )}
    </>
  );
}

function ArtifactDetails({ v }: { v: ArtifactStepView }) {
  if (v.error) return <p className="break-words">{v.error}</p>;
  if (v.op === "list") return <p>{v.count ? some(v.count, "artifact", "artifacts") : "None found."}</p>;
  if (v.op === "open") return <p className="break-words">Version {v.v}{v.path ? `, now ${v.path} among this chat's files` : ""}</p>;
  return <p className="break-words">{v.same ? `Version ${v.v} is the same text.` : `Version ${v.v}${v.path ? `, from ${v.path}` : ""}`}</p>;
}

/** (No line break between the number and its unit.) */
const distance = (km: number) => (km < 1 ? `${Math.max(100, Math.round(km * 10) * 100)}\u00a0m` : `${km < 10 ? km : int(km)}\u00a0km`);
export function PlacesDetails({ v }: { v: PlacesStepView }) {
  const missing = v.places.filter((p) => !p.found.length).map((p) => p.asked);
  const none = missing.length === v.places.length;
  return (
    <ol className="space-y-1.5">
      {v.places.map((p) => p.found.map((f, i) => (
        <li key={`${p.asked} ${i}`} className="min-w-0">
          <span className="block truncate text-foreground">{f.name}</span>
          <span className="block text-12 break-words">
            {p.weak ? `The closest to "${p.asked}": ` : ""}{f.about}{f.km === undefined ? "" : `, ${distance(f.km)} away`}
          </span>
        </li>
      )))}
      {/* Those that aren't there, in one line: the row above already says so when it's all of them. */}
      {missing.length > 0 && (
        <li className="min-w-0 break-words">
          {none && v.known && missing.length > 1 ? "" : `Not found: ${missing.slice(0, 3).join("; ")}${missing.length > 3 ? `; and ${missing.length - 3} more` : ""}. `}
          {v.known && `Streets and buildings are only known in ${v.known}.`}
        </li>
      )}
      {!!v.from?.length && <li className="text-12">Addresses from the {v.from.join(", ")}</li>}
    </ol>
  );
}

/** A page that couldn't be read, in plain words. */
export function pageProblem(error: string): string {
  if (/not from search results/i.test(error)) return "Not opened: this link wasn't in the search results.";
  if (/timed? ?out|timeout/i.test(error)) return "Not read: the page took too long to answer.";
  if (/too (large|big)|size/i.test(error)) return "Not read: the page is too large.";
  if (/\b(401|403)\b|forbidden|blocked|denied/i.test(error)) return "Not read: this site doesn't let automated readers in.";
  if (/\b429\b/.test(error)) return "Not read: the site got too many requests.";
  if (/\b404\b|not found/i.test(error)) return "Not read: the page wasn't found.";
  return `Not read: ${error.replace(/\.$/, "")}.`;
}

function StepDetails({ step }: { step: Step }) {
  const v = step.view;
  if (step.skipped) return <p>Not run: this reply had reached its limit.</p>;
  if (stepKind(step) === "chats") return <ChatsDetails v={v?.kind === "chats" ? v : null} />;
  if (step.name === "hic_knowledge" && step.status !== "running") return <p>HIC's own notes for the AI on what it is and how it works.</p>;
  if (step.name === "tool_help" && step.status !== "running") return <p>The app's own notes for the AI on how to do this.</p>;
  if (!v) return <p>{step.status === "running" ? "Working…" : stepKind(step) === "file" ? "Stopped before it was finished, so nothing was changed." : "No details."}</p>;
  if (v.kind === "file") return <FileDetails v={v} />;
  if (v.kind === "places") return <PlacesDetails v={v} />;
  if (v.kind === "artifact") return <ArtifactDetails v={v} />;
  if (v.kind === "python" || v.kind === "chats" || v.kind === "ask") return null; // (PythonDetails, ChatsDetails, Asked)
  if (v.error) {
    if (v.kind === "search") return <p className="break-words">{`The search didn't work: ${v.error}.`}</p>;
    return (
      <div className="min-w-0 space-y-0.5">
        <p className="break-words">{pageProblem(v.error)}</p>
        <span className="block truncate text-12">{v.url}</span>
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
            <span className="block truncate text-12">
              {hostOf(r.url)}
              {r.published ? `, ${r.published}` : ""}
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
      <span className="block truncate text-12">{url}</span>
      {v.chars !== undefined && (
        <span className="block text-12">
          {v.copy && v.cut ? "The first 20,000 characters" : `${int(v.chars)} characters${v.cut ? ", cut to the first 20,000" : ""}`}
        </span>
      )}
      {v.copy && <span className="block text-12">A copy from {v.copy}, which may be older: the site doesn't let automated readers in.</span>}
    </div>
  );
}

/** `live`: its reply is being written right now. `newest`: and nothing came after it yet. */
export function StepLine({ step, live, newest }: { step: Step; live?: boolean; newest?: boolean }) {
  const [appears] = useState(!!live);
  const { verb, what } = wordsOf(step);
  const running = step.status === "running";
  // Code is seen while it's written and while it runs, and until the reply goes on: a short run would be gone at once.
  const python = !step.skipped && step.name === "run_python" && typeof (step.args.code ?? step.live?.code) === "string";
  const fold = useLiveFold(python && !!live && (running || !!newest) && codeOf(step) !== "");
  return (
    <Collapsible className="not-prose min-w-0" open={fold.isOpen} onOpenChange={fold.onOpenChange}>
      <CollapsibleTrigger disabled={running && !python} aria-expanded={fold.expanded} className={cn(ROW, "disabled:hover:text-muted-foreground")}>
        <StepIcon step={step} live={appears} />
        <span className={cn("shrink-0", running && "shimmer-text")}>{verb}</span>
        {what && <span className="min-w-0 truncate">{what}</span>}
        {(step.view?.kind === "file" || step.view?.kind === "artifact") && <Changes added={step.view.added} removed={step.view.removed} className="shrink-0" />}
        {(!running || python) && <RowChevron open={fold.expanded} />}
      </CollapsibleTrigger>
      <CollapsibleContent className={FOLD}>
        {python ? <PythonDetails step={step} box={fold.boxed ? (fold.tall ? "tall" : "short") : undefined} /> : (
          <div className={cn("pt-1 pb-1", CAP)}>
            <div className="ml-[7px] border-l-2 border-border pl-4 text-13 text-muted-foreground">
              <StepDetails step={step} />
            </div>
          </div>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}

const PART_ICONS: Record<SummaryPart["kind"], (p: { className: string }) => ReactNode> = {
  thought: (p) => <BrainIcon {...p} />, search: (p) => <SearchIcon {...p} />, page: (p) => <GlobeIcon {...p} />, file: (p) => <FilePenIcon {...p} />, python: (p) => <CodeXmlIcon {...p} />, artifact: (p) => <LibraryIcon {...p} />, chats: (p) => <MessagesSquareIcon {...p} />, step: (p) => <ListIcon {...p} />,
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
        <ol className={cn("flex min-w-0 flex-col gap-1 pt-1 pb-0.5 text-14", CAP)}>
          {sources.map((s, i) => (
            <li key={s.url} className="flex min-w-0 items-baseline gap-2">
              <span className="w-4 shrink-0 text-right text-12 text-muted-foreground tabular-nums">{i + 1}.</span>
              <SiteIcon url={s.url} className="self-center" />
              <ExternalLink href={s.url} className="min-w-0 truncate underline-offset-2 hover:underline">
                {s.title || hostOf(s.url)}
              </ExternalLink>
              <span className="hidden shrink-0 text-12 text-muted-foreground sm:inline">{hostOf(s.url)}</span>
            </li>
          ))}
        </ol>
      </CollapsibleContent>
    </Collapsible>
  );
}
