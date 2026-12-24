// How each tool's step looks: its words, its icon, and how the icon moves while the tool works (index.css, .step-*). A new
// tool is one entry here. What a step shows when it's opened is in WebSteps.tsx (StepDetails).

import type { FileStepView, Step } from "@/lib/api";
import { hostOf } from "@/lib/steps";
import { cn } from "@/lib/utils";
import {
  CircleSlashIcon, CopyIcon, FilePenLineIcon, FilePlusIcon, FileTextIcon, FolderInputIcon, FolderTreeIcon as TreeIcon, GlobeIcon, ImageIcon, SearchIcon, TextSearchIcon, Trash2Icon, TriangleAlertIcon, WrenchIcon,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { FolderTreeIcon } from "./icons/FolderTreeIcon";
import { ScanTextIcon } from "./icons/ScanTextIcon";
import { WritingIcon } from "./icons/WritingIcon";

export interface Look {
  /** While it runs, done, failed. What it's about comes after them. */
  words: [string, string, string];
  Icon: LucideIcon;
  /** While it runs: a class that moves the icon, or an icon of its own. */
  motion: string | ((p: { className: string }) => ReactNode);
  /** What it's about: a file, words, a site. */
  what?: (step: Step) => string;
}

const file = (s: Step): FileStepView | null => (s.view?.kind === "file" ? s.view : null);
const path = (s: Step) => file(s)?.path ?? String(s.args.path ?? "");
const moved = (s: Step) => {
  const to = file(s)?.to ?? String(s.args.to ?? "");
  return to ? `${path(s)} to ${to}` : path(s);
};

const LOOKS: Record<string, Look> = {
  web_search: { words: ["Searching:", "Searched:", "Search failed:"], Icon: SearchIcon, motion: "searching", what: (s) => (s.view?.kind === "search" ? s.view.query : String(s.args.query ?? "")) },
  open_page: { words: ["Reading:", "Read:", "Couldn't read:"], Icon: GlobeIcon, motion: (p) => <ScanTextIcon on {...p} />, what: (s) => hostOf(s.view?.kind === "page" ? (s.view.finalUrl ?? s.view.url) : String(s.args.url ?? "")) },
  ls: { words: ["Listing files", "Listed files", "Couldn't list files"], Icon: TreeIcon, motion: (p) => <FolderTreeIcon draws {...p} />, what: (s) => (path(s) ? `in ${path(s)}` : "") },
  read: { words: ["Reading", "Read", "Couldn't read"], Icon: FileTextIcon, motion: (p) => <ScanTextIcon on {...p} />, what: path },
  view: { words: ["Looking at", "Looked at", "Couldn't look at"], Icon: ImageIcon, motion: "step-looks", what: path },
  search: { words: ["Searching files for", "Searched files for", "Couldn't search files for"], Icon: TextSearchIcon, motion: "searching", what: (s) => file(s)?.query ?? String(s.args.query ?? "") },
  write: { words: ["Writing", "Created", "Couldn't write"], Icon: FilePlusIcon, motion: (p) => <WritingIcon on {...p} />, what: path },
  edit: { words: ["Editing", "Edited", "Couldn't edit"], Icon: FilePenLineIcon, motion: (p) => <WritingIcon on {...p} />, what: path },
  move: { words: ["Moving", "Moved", "Couldn't move"], Icon: FolderInputIcon, motion: "step-moves", what: moved },
  copy: { words: ["Copying", "Copied", "Couldn't copy"], Icon: CopyIcon, motion: "step-copies", what: moved },
  delete: { words: ["Asking to delete", "Asked to delete", "Couldn't ask to delete"], Icon: Trash2Icon, motion: "step-asks", what: path },
};
const OTHER: Look = { words: ["Running", "Ran", "Couldn't run"], Icon: WrenchIcon, motion: "step-asks", what: (s) => s.name };
export const lookOf = (name: string): Look => LOOKS[name] ?? OTHER;

export function wordsOf(step: Step): { verb: string; what: string } {
  const look = lookOf(step.name);
  const what = look.what?.(step) ?? "";
  if (step.skipped) return { verb: "Skipped", what };
  if (step.status === "running") return { verb: look.words[0], what };
  if (step.status === "error") return { verb: step.view || !(step.name in LOOKS) ? look.words[2] : "Not finished:", what };
  return { verb: step.name === "write" && file(step)?.created === false ? "Rewrote" : look.words[1], what };
}

/** The moving icon lies over the still one, and fades into it when the step is done. `live`: it was seen running. */
export function StepIcon({ step, live }: { step: Step; live: boolean }) {
  const look = lookOf(step.name);
  const running = step.status === "running";
  const Still = step.skipped ? CircleSlashIcon : step.status === "error" ? TriangleAlertIcon : look.Icon;
  const size = "size-3.5";
  return (
    <span className="step-icon" data-running={running || undefined} aria-hidden>
      <Still className={size} />
      {(running || live) && <span className="step-icon-moving">{typeof look.motion === "string" ? <look.Icon className={cn(size, look.motion)} /> : look.motion({ className: size })}</span>}
    </span>
  );
}
