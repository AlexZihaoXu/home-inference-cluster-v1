// The row under a finished answer: versions, Copy, Retry, Branch in new chat, Read aloud, and the answer's stats
// (a one-line summary; tap or click it for the details, with the answer's date and time).

import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { ChatMessage } from "@/lib/api";
import { detailRows, summaryParts } from "@/lib/stats";
import { dateTimeLabel } from "@/lib/time";
import { useApp } from "@/state";
import { ReadAnswer } from "@/read-aloud/ReadAloud";
import { Flow } from "./InOut";
import { CopyMessageButton } from "./CopyCode";
import { GitBranchIcon, InfoIcon, RefreshCwIcon } from "lucide-react";
import type { ReactNode } from "react";

const EFFORT_LABELS: Record<string, string> = { none: "Instant", minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "Max" };

function IconButton({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          className="size-7 shrink-0 text-muted-foreground hover:text-foreground"
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}

export function AnswerActions({
  m, answer, toCopy, disabled, last, onRetry, onBranch,
}: {
  m: ChatMessage;
  /** The answer's Markdown as stored (the last round's text: no thinking, steps or sources); "" for none. */
  answer: string;
  /** What Copy gives: the answer with its widgets as plain text. */
  toCopy: () => string;
  disabled: boolean;
  /** The chat's last reply: only this one says how large the chat is now. */
  last: boolean;
  onRetry: (m: ChatMessage) => void;
  onBranch: (m: ChatMessage) => void;
}) {
  const { boot } = useApp();
  const stats = m.stats ?? null;
  const { input, output, context, speed, ttft } = summaryParts(stats);
  const effortId = stats?.effort ?? m.effort;
  const effortLabel = effortId
    ? (boot?.node.effort.levels.find((l) => l.id === effortId)?.label ?? EFFORT_LABELS[effortId] ?? effortId)
    : null;
  const rows = detailRows({ stats, thinkingMs: m.thinkingMs, effortLabel, status: m.status, stopReason: m.stopReason });
  const main = output !== null || speed !== null;
  const hasSummary = main || ttft !== null;

  return (
    <>
      {answer.trim() && <CopyMessageButton text={toCopy} />}
      <IconButton label="Retry" onClick={() => onRetry(m)} disabled={disabled}>
        <RefreshCwIcon className="size-4" />
      </IconButton>
      <IconButton label="Branch in new chat" onClick={() => onBranch(m)}>
        <GitBranchIcon className="size-4" />
      </IconButton>
      <ReadAnswer id={m.id} answer={answer} />
      <Popover>
        <PopoverTrigger asChild>
          {hasSummary ? (
            <button
              type="button"
              aria-label="Answer details"
              className="ml-0.5 flex h-7 min-w-0 items-center overflow-hidden rounded-md px-1.5 text-[12px] whitespace-nowrap text-muted-foreground tabular-nums outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 data-[state=open]:bg-accent data-[state=open]:text-foreground"
            >
              <span className="reply-stats">
                {input && <Flow way="in">{input}</Flow>}
                {output && <Flow way="out">{output}</Flow>}
                {last && context && <Flow way="context" className={main ? "max-sm:hidden" : undefined}>{context}</Flow>}
                {speed && <span>{speed}</span>}
                {/* Phones show tokens and speed only; the time to first token is in the details. */}
                {ttft && <span className={main ? "hidden sm:inline" : undefined}>{ttft}</span>}
              </span>
            </button>
          ) : (
            <Button variant="ghost" size="icon-sm" className="size-7 shrink-0 text-muted-foreground hover:text-foreground" aria-label="Answer details">
              <InfoIcon className="size-4" />
            </Button>
          )}
        </PopoverTrigger>
        <PopoverContent align="start" className="w-[min(22rem,calc(100vw-2rem))] p-3.5" aria-label="Answer details">
          <p className="mb-2 text-[13px] font-medium">{dateTimeLabel(m.createdAt)}</p>
          {rows.length > 0 && (
            <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1.5 border-t pt-2.5 text-[13px]">
              {rows.map((r) => (
                <div key={r.label} className="contents">
                  <dt className="min-w-0">
                    <span className="block">{r.label}</span>
                    {r.hint && <span className="block text-[12px] leading-tight text-muted-foreground">{r.hint}</span>}
                  </dt>
                  <dd className="text-right tabular-nums">{r.value}</dd>
                </div>
              ))}
            </dl>
          )}
        </PopoverContent>
      </Popover>
    </>
  );
}
