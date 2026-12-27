// How each tool's step looks: its words, its icon, and how the icon moves while the tool works (index.css, .step-*). A new
// tool is one entry here. What a step shows when it's opened is in WebSteps.tsx (StepDetails).

import type { ArtifactStepView, ChatsStepView, FileStepView, PlacesStepView, PythonStepView, Step } from "@/lib/api";
import { hostOf } from "@/lib/steps";
import { cn } from "@/lib/utils";
import {
  BookOpenIcon, CircleSlashIcon, CodeXmlIcon, CopyIcon, FilePenLineIcon, FilePlusIcon, FileTextIcon, FolderInputIcon, FolderTreeIcon as TreeIcon, GlobeIcon, ImageIcon, LibraryIcon, LinkIcon, MapPinIcon, MapPinnedIcon, MessageCircleQuestionMarkIcon, MessagesSquareIcon, SearchIcon, TextSearchIcon, Trash2Icon, TriangleAlertIcon, WrenchIcon,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { CodeIcon } from "./icons/CodeIcon";
import { FolderTreeIcon } from "./icons/FolderTreeIcon";
import { HourglassIcon } from "./icons/HourglassIcon";
import { ScanTextIcon } from "./icons/ScanTextIcon";
import { WritingIcon } from "./icons/WritingIcon";

export interface Look {
  /** While it runs, done, failed. What it's about comes after them. */
  words: [string, string, string];
  Icon: LucideIcon;
  /** While it runs: a class that moves the icon, or an icon of its own. */
  motion: string | ((p: { className: string }, step: Step) => ReactNode);
  /** Other words than those, for some of its steps. */
  says?: (step: Step) => { verb: string; what: string } | null;
  /** What it's about: a file, words, a site. */
  what?: (step: Step) => string;
}

const file = (s: Step): FileStepView | null => (s.view?.kind === "file" ? s.view : null);
const path = (s: Step) => file(s)?.path ?? String(s.args.path ?? "");
const moved = (s: Step) => {
  const to = file(s)?.to ?? String(s.args.to ?? "");
  return to ? `${path(s)} to ${to}` : path(s);
};

const artifact = (s: Step): ArtifactStepView | null => (s.view?.kind === "artifact" ? s.view : null);

/** The files of a run, and how one ended that failed. */
const given = (s: Step) => {
  const files = (s.view?.kind === "python" ? s.view.files : Array.isArray(s.args.files) ? (s.args.files as unknown[]).map(String) : null) ?? [];
  return files.length ? `with ${files.length === 1 ? files[0]!.split("/").pop() : `${files.length} files`}` : "";
};
/** "KeyError: 'b'", the line of a traceback that says it. */
const reason = (v: PythonStepView) => v.error?.split("\n").reverse().find((l) => /^\w/.test(l)) ?? "";
function pythonSays(s: Step): { verb: string; what: string } | null {
  if (s.status === "running") return s.stage && s.stage !== "running" && s.stage !== "asking" ? { verb: { writing: "Writing Python", waiting: "Waiting to run Python", starting: "Starting Python" }[s.stage], what: given(s) } : null;
  const v = s.view?.kind === "python" ? s.view : null;
  if (s.status !== "error") return null;
  switch (v?.ended) {
    case undefined: return { verb: "Not finished:", what: "Python" };
    case "error": return { verb: "Python failed:", what: reason(v!) };
    case "time": return { verb: "Python stopped:", what: "it took too long" };
    case "memory": return { verb: "Python stopped:", what: "out of memory" };
    case "output": return { verb: "Python stopped:", what: "it printed too much" };
    default: return null;
  }
}

const looked = (s: Step): ChatsStepView | null => (s.view?.kind === "chats" ? s.view : null);
/** Nothing was looked at, because the person didn't allow it: no error. */
const refused = (s: Step) => ["denied", "unanswered", "stopped"].includes(looked(s)?.ended ?? "");
const chatWords = (asking: string, didnt: string, what: (s: Step) => string) => (s: Step) =>
  s.status === "running" && s.stage === "asking" ? { verb: asking, what: what(s) } : s.status === "error" && !s.skipped && (!s.view || refused(s)) ? { verb: didnt, what: what(s) } : null;
const words = (s: Step) => looked(s)?.query ?? String(s.args.query ?? "");
const chatTitle = (s: Step) => looked(s)?.chats?.[0]?.title ?? s.ask?.title ?? (looked(s)?.ended === "found" ? "you've since deleted" : "");
const asks = (Icon: LucideIcon, motion: string) => (p: { className: string }, s: Step) => (s.stage === "asking" ? <MessageCircleQuestionMarkIcon className={cn(p.className, "step-asks")} /> : <Icon className={cn(p.className, motion)} />);

const placed = (s: Step): PlacesStepView | null => (s.view?.kind === "places" ? s.view : null);
/** "Hyde Park, London", "6 places", "4 of 6 places". */
function placesOf(s: Step): string {
  const asked = placed(s)?.places.map((p) => p.asked) ?? (Array.isArray(s.args.places) ? s.args.places.map(String) : []);
  const found = placed(s)?.places.filter((p) => p.found.length).length ?? asked.length;
  return asked.length < 2 ? (asked[0] ?? "") : `${found && found < asked.length ? `${found} of ` : ""}${asked.length} places`;
}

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
  download_link: { words: ["Making a link to", "Made a link to", "Couldn't make a link to"], Icon: LinkIcon, motion: "step-looks", what: path },
  publish_artifact: {
    words: ["Publishing", "Published", "Couldn't publish"], Icon: LibraryIcon, motion: "step-moves", what: (s) => artifact(s)?.title ?? String(s.args.title ?? s.args.path ?? ""),
    says: (s) => {
      const v = artifact(s);
      return s.status === "done" && v && !v.created ? { verb: v.same ? "Already published:" : "Updated", what: v.title ?? "" } : null;
    },
  },
  list_artifacts: { words: ["Looking through artifacts", "Looked through artifacts", "Couldn't look through artifacts"], Icon: LibraryIcon, motion: "step-looks", what: (s) => ((q) => (q ? `for ${q}` : ""))(artifact(s)?.query ?? String(s.args.query ?? "")) },
  open_artifact: { words: ["Opening", "Opened", "Couldn't open"], Icon: LibraryIcon, motion: "step-looks", what: (s) => artifact(s)?.title ?? "an artifact" },
  search_chats: { words: ["Searching your chats for", "Searched your chats for", "Couldn't search your chats for"], Icon: MessagesSquareIcon, motion: asks(SearchIcon, "searching"), what: words, says: chatWords("Asking to search your chats for", "Didn't search your chats for", words) },
  open_chat: { words: ["Reading the chat", "Read the chat", "Couldn't read a chat"], Icon: MessagesSquareIcon, motion: (p, s) => (s.stage === "asking" ? asks(SearchIcon, "")(p, s) : <ScanTextIcon on {...p} />), what: chatTitle, says: chatWords("Asking to read the chat", "Didn't read the chat", chatTitle) },
  find_place: {
    words: ["Looking up on the map:", "Looked up on the map:", "Couldn't look up on the map:"], Icon: MapPinnedIcon, motion: "step-looks", what: placesOf,
    says: (s) => (placed(s)?.places.every((p) => !p.found.length) ? { verb: "Not found on the map:", what: placesOf(s) } : null),
  },
  // While they are written, or when they were called wrongly: a question that was asked has its own card (Asking.tsx).
  ask_user: { words: ["Asking you something", "Asked you something", ""], Icon: MessageCircleQuestionMarkIcon, motion: "step-asks", says: (s) => (s.status === "error" ? { verb: "Couldn't ask you something", what: "" } : null) },
  ask_location: { words: ["Asking where you are", "Asked where you are", ""], Icon: MapPinIcon, motion: "step-asks", says: (s) => (s.status === "error" ? { verb: "Couldn't ask where you are", what: "" } : null) },
  tool_help: { words: ["Reading up on", "Read up on", "Couldn't read up on"], Icon: BookOpenIcon, motion: (p) => <ScanTextIcon on {...p} />, what: (s) => TOPICS[String(s.args.topic ?? "")] ?? "its tools" },
  hic_knowledge: { words: ["Reading up on", "Read up on", "Couldn't read up on"], Icon: BookOpenIcon, motion: (p) => <ScanTextIcon on {...p} />, what: (s) => { const q = String(s.args.search ?? "").trim(), p = String(s.args.page ?? "").split("/").pop()!.replace(/\.md$/, "").replaceAll("-", " "); return q ? `HIC: ${q}` : p ? `HIC: ${p}` : "HIC"; } },
  run_python: {
    words: ["Running Python", "Ran Python", "Couldn't run Python"], Icon: CodeXmlIcon, what: (s) => (s.status === "error" ? "" : given(s)), says: pythonSays,
    motion: (p, s) => (s.stage === "writing" ? <WritingIcon on {...p} /> : s.stage === "waiting" ? <HourglassIcon {...p} /> : <CodeIcon on {...p} />),
  },
};
/** The pages and guides of tool_help (server: tool-docs/). */
const TOPICS: Record<string, string> = { widgets: "widgets", files: "files", artifacts: "artifacts", python: "Python", web: "web search", chats: "your other chats", places: "finding places", asking: "asking you", app: "this app", teaching: "teaching", research: "research", writing: "writing", making: "making things" };
const OTHER: Look = { words: ["Running", "Ran", "Couldn't run"], Icon: WrenchIcon, motion: "step-asks", what: (s) => s.name };
export const lookOf = (name: string): Look => LOOKS[name] ?? OTHER;

export function wordsOf(step: Step): { verb: string; what: string } {
  const look = lookOf(step.name);
  const what = look.what?.(step) ?? "";
  if (step.skipped) return { verb: "Skipped", what: what || (step.name === "run_python" ? "Python" : "") };
  const said = look.says?.(step);
  if (said) return said;
  if (step.status === "running") return { verb: look.words[0], what };
  if (step.status === "error") return { verb: step.view || step.name === "tool_help" || step.name === "hic_knowledge" || !(step.name in LOOKS) ? look.words[2] : "Not finished:", what };
  return { verb: step.name === "write" && file(step)?.created === false ? "Rewrote" : look.words[1], what };
}

/** The moving icon lies over the still one, and fades into it when the step is done. `live`: it was seen running. */
export function StepIcon({ step, live }: { step: Step; live: boolean }) {
  const look = lookOf(step.name);
  const running = step.status === "running";
  const Still = step.skipped || refused(step) ? CircleSlashIcon : step.status === "error" ? TriangleAlertIcon : look.Icon;
  const size = "size-3.5";
  return (
    <span className="step-icon" data-running={running || undefined} aria-hidden>
      <Still className={size} />
      {(running || live) && <span className="step-icon-moving">{typeof look.motion === "string" ? <look.Icon className={cn(size, look.motion)} /> : <span key={step.stage ?? ""} className="step-icon-stage">{look.motion({ className: size }, step)}</span>}</span>}
    </span>
  );
}
