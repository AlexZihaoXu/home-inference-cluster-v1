// The model looks into the person's other chats (INF-23): the card that asks for their word, and what a step shows of the chats
// it looked at. The answer counts on the server only; the card goes when the reply says that it was answered, in every tab.

import "@/files/files.css";
import type { ChatsStepView, SearchAnswer, SearchQuestion, Step } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { LoaderCircleIcon, MessagesSquareIcon } from "lucide-react";
import { createContext, type MouseEvent, useContext, useRef, useState } from "react";
import "./chat-search.css";

export interface ChatSearch {
  /** It may search from this chat without asking. */
  allowed: boolean;
  answer: (question: string, a: SearchAnswer) => Promise<void>;
  askAgain: () => void;
  openChat: (id: string) => void;
}
export const ChatSearchContext = createContext<ChatSearch | null>(null);

const ANSWERS: Array<[SearchAnswer, string]> = [["once", "Allow once"], ["chat", "Allow in this chat"], ["deny", "Deny"]];

/** The question of a running reply. It folds away once it's answered. */
export function SearchCard({ steps }: { steps: readonly Step[] }) {
  const asking = steps.find((s) => s.status === "running" && s.stage === "asking")?.ask ?? null;
  const last = useRef<SearchQuestion | null>(null);
  if (asking) last.current = asking;
  const q = last.current;
  if (!q) return null;
  return (
    <div className="chat-ask" data-open={!!asking} inert={!asking}>
      <div><Card key={q.id} q={q} /></div>
    </div>
  );
}

function Card({ q }: { q: SearchQuestion }) {
  const search = useContext(ChatSearchContext);
  const [busy, setBusy] = useState<SearchAnswer | null>(null);
  const title = q.way === "search" ? "Search your other chats?" : "Read another chat of yours?";
  const give = (a: SearchAnswer) => {
    if (!search) return;
    setBusy(a);
    // It stays until the reply says that it was answered; if that never comes, one can try again.
    search.answer(q.id, a).then(() => setTimeout(() => setBusy(null), 4000), () => setBusy(null));
  };
  return (
    <div className="file-card chat-ask-card file-in" role="group" aria-label={title}>
      <span className="file-tile" aria-hidden><MessagesSquareIcon className="size-5" /></span>
      <div className="chat-ask-text">
        <p className="chat-ask-title">{title}</p>
        <p className="chat-ask-what">{q.way === "search" ? <>For <bdi>{q.query}</bdi></> : <><bdi>{q.title}</bdi>{(q.from ?? 1) > 1 && `, from message ${q.from}`}</>}</p>
      </div>
      <div className="chat-ask-buttons">
        {ANSWERS.map(([a, label]) => (
          <Button key={a} variant="outline" className="file-ask-button bg-transparent" disabled={!search || !!busy} onClick={() => give(a)}>
            {busy === a && <LoaderCircleIcon className="animate-spin" aria-hidden />}
            {label}
          </Button>
        ))}
      </div>
    </div>
  );
}

const day = (ms: number) => new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric", ...(new Date(ms).getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }) });

/** Why nothing was looked at, in plain words. */
const WHY: Record<Exclude<ChatsStepView["ended"], "found" | "failed">, string> = {
  denied: "You didn't allow it, so nothing was looked at.",
  unanswered: "The question wasn't answered in time, so nothing was looked at.",
  stopped: "Stopped, so nothing was looked at.",
};

export function ChatsDetails({ v }: { v: ChatsStepView | null }) {
  const search = useContext(ChatSearchContext);
  if (!v) return <p>It was cut off, so nothing was looked at.</p>;
  if (v.ended !== "found") return <p className="break-words">{v.ended === "failed" ? v.error : WHY[v.ended]}</p>;
  const chats = v.chats ?? [];
  const gone = (v.count ?? 0) - chats.length;
  const open = (id: string) => (e: MouseEvent) => {
    if (!search || e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
    e.preventDefault();
    search.openChat(id);
  };
  return (
    <div className="space-y-1.5">
      {!v.count && <p>Nothing was found.</p>}
      {chats.map((c) => (
        <div key={c.id} className="min-w-0">
          <a href={`/c/${c.id}`} onClick={open(c.id)} className="block truncate text-foreground underline-offset-2 hover:underline">{c.title}</a>
          <span className="block truncate text-[12px]">{v.way === "open" ? `Messages ${v.from} to ${v.to} of ${v.total}` : `${day(c.at)}${c.pieces?.[0]?.text ? `: ${c.pieces[0].text}` : ""}`}</span>
        </div>
      ))}
      {gone > 0 && v.way === "open" && <p>You have deleted this chat since.</p>}
      {gone > 0 && v.way === "search" && <p>{gone === 1 ? "One chat" : `${gone} chats`} that {gone === 1 ? "was" : "were"} found here {gone === 1 ? "has" : "have"} been deleted since.</p>}
      {v.by === "chat" && search?.allowed && (
        <p className="text-[12px]">Allowed in this chat. <button type="button" onClick={search.askAgain} className="text-link underline-offset-2 hover:underline">Ask again</button></p>
      )}
    </div>
  );
}
