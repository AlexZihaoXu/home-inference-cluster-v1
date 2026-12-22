// Tool steps in an answer ("Searched: …", "Read: …"), one small collapsible line each, and the list
// of sources under the answer. Links open in a new tab without a referrer or opener.

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import type { Source, Step } from "@/lib/api";
import { hostOf } from "@/lib/steps";
import { cn } from "@/lib/utils";
import { ChevronRightIcon, GlobeIcon, LoaderCircleIcon, SearchIcon, TriangleAlertIcon } from "lucide-react";
import type { ReactNode } from "react";

const int = (n: number) => Math.round(n).toLocaleString("en-US");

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
    const verb = step.status === "running" ? "Searching" : step.status === "error" ? "Search failed" : "Searched";
    return { verb, what: q };
  }
  if (step.name === "open_page") {
    const url = v?.kind === "page" ? (v.finalUrl ?? v.url) : String(step.args.url ?? "");
    const verb = step.status === "running" ? "Reading" : step.status === "error" ? "Couldn't read" : "Read";
    return { verb, what: hostOf(url) };
  }
  return { verb: step.status === "running" ? "Running" : "Ran", what: step.name };
}

function StepDetails({ step }: { step: Step }) {
  const v = step.view;
  if (!v) return <p>{step.status === "running" ? "Working…" : "No details."}</p>;
  if (v.error) {
    return <p className="break-words">{v.kind === "search" ? `The search didn't work: ${v.error}.` : `${v.url}: ${v.error}.`}</p>;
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
      <span className="block text-[12px]">
        {int(v.chars)} characters{v.cut ? `, cut to the first 20,000` : ""}
      </span>
    </div>
  );
}

export function StepLine({ step }: { step: Step }) {
  const { verb, what } = label(step);
  const running = step.status === "running";
  const Icon = running ? LoaderCircleIcon : step.status === "error" ? TriangleAlertIcon : step.name === "web_search" ? SearchIcon : GlobeIcon;
  return (
    <Collapsible className="not-prose min-w-0">
      <CollapsibleTrigger
        disabled={running}
        className="group/step flex max-w-full min-w-0 items-center gap-1.5 py-0.5 text-left text-[14px] text-muted-foreground transition-colors hover:text-foreground disabled:hover:text-muted-foreground"
      >
        <Icon className={cn("size-3.5 shrink-0", running && "animate-spin")} aria-hidden />
        <span className={cn("shrink-0", running && "shimmer-text")}>{verb}:</span>
        <span className="min-w-0 truncate">{what}</span>
        {!running && <ChevronRightIcon className="size-3.5 shrink-0 transition-transform group-data-[state=open]/step:rotate-90" aria-hidden />}
      </CollapsibleTrigger>
      <CollapsibleContent className="mt-1 mb-1.5 ml-[7px] border-l-2 border-border pl-4 text-[13px] text-muted-foreground">
        <StepDetails step={step} />
      </CollapsibleContent>
    </Collapsible>
  );
}

export function StepList({ steps }: { steps: Step[] }) {
  return (
    <div className="mb-3 flex min-w-0 flex-col gap-0.5">
      {steps.map((s) => (
        <StepLine key={s.id} step={s} />
      ))}
    </div>
  );
}

export function SourceList({ sources }: { sources: Source[] }) {
  if (sources.length === 0) return null;
  return (
    <div className="not-prose mt-3 min-w-0">
      <p className="mb-1 text-[13px] font-medium text-muted-foreground">Sources</p>
      <ol className="flex min-w-0 flex-col gap-1 text-[14px]">
        {sources.map((s, i) => (
          <li key={s.url} className="flex min-w-0 items-baseline gap-2">
            <span className="w-4 shrink-0 text-right text-[12px] text-muted-foreground tabular-nums">{i + 1}.</span>
            <ExternalLink href={s.url} className="min-w-0 truncate underline-offset-2 hover:underline">
              {s.title || hostOf(s.url)}
            </ExternalLink>
            <span className="hidden shrink-0 text-[12px] text-muted-foreground sm:inline">{hostOf(s.url)}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}
