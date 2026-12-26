// The chat menu (Pin, Rename, Copy link, Delete) and the app's dialogs: rename, delete confirmation,
// the link box (no clipboard over plain HTTP, so the link is shown already selected) and search.

import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { artifacts } from "@/artifacts/calls";
import "@/artifacts/artifacts.css";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { api, type ChatSummary, type SearchResult } from "@/lib/api";
import { lastUsedLabel, separatorLabel } from "@/lib/time";
import { cn } from "@/lib/utils";
import { useApp } from "@/state";
import { LinkIcon, MapPinOffIcon, MessageCircleQuestionMarkIcon, PencilIcon, PinIcon, PinOffIcon, SearchIcon, Trash2Icon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

/** How an entry of a menu looks. */
export const MENU_ITEM = "cursor-pointer gap-3 rounded-lg px-2.5 py-2 text-14 [&_svg:not([class*='size-'])]:size-[17px]";

export function ChatMenuItems({ chat }: { chat: ChatSummary }) {
  const { togglePin, askBeforeSearch, askBeforeLocation, setDialog } = useApp();
  const item = MENU_ITEM;
  return (
    <>
      {!chat.incognito && (
        <DropdownMenuItem className={item} onSelect={() => void togglePin(chat)}>
          {chat.pinned ? <PinOffIcon /> : <PinIcon />}
          {chat.pinned ? "Unpin" : "Pin"}
        </DropdownMenuItem>
      )}
      <DropdownMenuItem className={item} onSelect={() => setDialog({ kind: "rename", chat })}>
        <PencilIcon />
        Rename
      </DropdownMenuItem>
      <DropdownMenuItem className={item} onSelect={() => setDialog({ kind: "link", chat })}>
        <LinkIcon />
        Copy link
      </DropdownMenuItem>
      {/* Only where it was allowed for good: these take that back. */}
      {chat.searchAllowed && (
        <DropdownMenuItem className={item} onSelect={() => void askBeforeSearch(chat)}>
          <MessageCircleQuestionMarkIcon />
          Ask before searching chats
        </DropdownMenuItem>
      )}
      {chat.locationAllowed && (
        <DropdownMenuItem className={item} onSelect={() => void askBeforeLocation(chat)}>
          <MapPinOffIcon />
          Ask before sharing location
        </DropdownMenuItem>
      )}
      <DropdownMenuSeparator />
      <DropdownMenuItem
        className={cn(item, "text-destructive focus:text-destructive [&_svg]:!text-destructive")}
        onSelect={() => setDialog({ kind: "delete", chat })}
      >
        <Trash2Icon />
        Delete
      </DropdownMenuItem>
    </>
  );
}

export function AppDialogs() {
  const { dialog, setDialog } = useApp();
  const close = (open: boolean) => {
    if (!open) setDialog(null);
  };
  return (
    <>
      <RenameDialog chat={dialog?.kind === "rename" ? dialog.chat : null} onOpenChange={close} />
      <DeleteDialog chat={dialog?.kind === "delete" ? dialog.chat : null} onOpenChange={close} />
      <LinkDialog chat={dialog?.kind === "link" ? dialog.chat : null} onOpenChange={close} />
      <SearchDialog open={dialog?.kind === "search"} onOpenChange={close} />
    </>
  );
}

function RenameDialog({ chat, onOpenChange }: { chat: ChatSummary | null; onOpenChange: (o: boolean) => void }) {
  const { rename } = useApp();
  const [value, setValue] = useState("");
  useEffect(() => setValue(chat?.title ?? ""), [chat]);
  const save = () => {
    const t = value.trim();
    if (chat && t) void rename(chat, t);
    onOpenChange(false);
  };
  return (
    <Dialog open={!!chat} onOpenChange={onOpenChange}>
      <DialogContent className="rounded-2xl sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Rename chat</DialogTitle>
          <DialogDescription className="sr-only">Give this chat a new title.</DialogDescription>
        </DialogHeader>
        <Input
          autoFocus
          value={value}
          maxLength={200}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") save();
          }}
          className="h-10 text-15 md:text-15"
        />
        <DialogFooter>
          <Button variant="outline" className="rounded-full" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button className="rounded-full" disabled={!value.trim()} onClick={save}>
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DeleteDialog({ chat, onOpenChange }: { chat: ChatSummary | null; onOpenChange: (o: boolean) => void }) {
  const { remove } = useApp();
  /** The artifacts that began in it, and whether they go too. They are the person's, so not unless they say so. */
  const [begun, setBegun] = useState(0);
  const [too, setToo] = useState(false);
  const id = chat && !chat.incognito ? chat.id : null;
  useEffect(() => {
    if (!id) return;
    let gone = false;
    setBegun(0);
    setToo(false);
    artifacts.begun(id).then((r) => !gone && setBegun(r.begun), () => {});
    return () => {
      gone = true;
    };
  }, [id]);
  return (
    <AlertDialog open={!!chat} onOpenChange={onOpenChange}>
      <AlertDialogContent className="rounded-2xl sm:max-w-md">
        <AlertDialogHeader>
          <AlertDialogTitle>Delete chat?</AlertDialogTitle>
          <AlertDialogDescription>
            This deletes <strong className="font-semibold text-foreground">{chat?.title ?? "this chat"}</strong> and all its
            versions. It can't be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {begun > 0 && (
          <label className="artifact-too">
            <input type="checkbox" checked={too} onChange={(e) => setToo(e.target.checked)} />
            <span>
              Also delete {begun === 1 ? "the artifact" : `the ${begun} artifacts`} that began in it
              <span className="block text-13 leading-l18 text-muted-foreground">Otherwise {begun === 1 ? "it stays" : "they stay"} in your artifacts.</span>
            </span>
          </label>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel className="rounded-full">Cancel</AlertDialogCancel>
          <AlertDialogAction
            className="rounded-full bg-destructive-solid text-white hover:bg-destructive-solid/90"
            onClick={() => chat && void remove(chat, begun > 0 && too)}
          >
            Delete
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function LinkDialog({ chat, onOpenChange }: { chat: ChatSummary | null; onOpenChange: (o: boolean) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const url = chat ? `${window.location.origin}/c/${chat.id}` : "";
  const select = () => {
    ref.current?.focus();
    ref.current?.select();
  };
  return (
    <Dialog open={!!chat} onOpenChange={onOpenChange}>
      <DialogContent className="rounded-2xl sm:max-w-md" onOpenAutoFocus={(e) => {
        e.preventDefault();
        requestAnimationFrame(select);
      }}>
        <DialogHeader>
          <DialogTitle>Link to this chat</DialogTitle>
          <DialogDescription>The link is selected; copy it with Ctrl+C (⌘C on a Mac).</DialogDescription>
        </DialogHeader>
        <Input ref={ref} readOnly value={url} onFocus={(e) => e.currentTarget.select()} onClick={select} className="h-10 font-mono text-13 md:text-13" />
      </DialogContent>
    </Dialog>
  );
}

function SearchDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const { navigate, chats } = useApp();
  const [q, setQ] = useState("");
  const [results, setResults] = useState<SearchResult[] | null>(null);
  const [active, setActive] = useState(0);

  useEffect(() => {
    if (!open) {
      setQ("");
      setResults(null);
    }
  }, [open]);

  useEffect(() => {
    const query = q.trim();
    if (!query) {
      setResults(null);
      return;
    }
    let cancelled = false;
    const t = window.setTimeout(() => {
      api.search(query).then(
        (r) => {
          if (!cancelled) {
            setResults(r.results);
            setActive(0);
          }
        },
        () => !cancelled && setResults([]),
      );
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [q]);

  const list: Array<SearchResult | (typeof chats)[number]> = results ?? chats.slice(0, 8);
  const pick = (id: string) => {
    navigate(`/c/${id}`);
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="search-window top-[20%] translate-y-0 gap-0 overflow-hidden rounded-2xl p-0 sm:max-w-xl" showCloseButton={false}>
        <DialogTitle className="sr-only">Search chats</DialogTitle>
        <DialogDescription className="sr-only">Search chat titles and messages.</DialogDescription>
        <div className="flex items-center gap-2 border-b px-4">
          <SearchIcon className="size-4 text-muted-foreground" />
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") setActive((a) => Math.min(list.length - 1, a + 1));
              if (e.key === "ArrowUp") setActive((a) => Math.max(0, a - 1));
              if (e.key === "Enter" && list[active]) pick(list[active]!.id);
            }}
            placeholder="Search chats…"
            className="h-12 flex-1 bg-transparent text-15 outline-none placeholder:text-muted-foreground"
          />
        </div>
        <div className="thin-scroll max-h-[min(60vh,420px)] overflow-y-auto overscroll-contain p-2">
          {!results && <div className="px-3 pt-1 pb-2 text-muted-foreground">Recent</div>}
          {results && results.length === 0 && <div className="px-3 py-6 text-center text-muted-foreground">No chats found</div>}
          {list.map((c, i) => (
            <button
              key={c.id}
              type="button"
              onMouseEnter={() => setActive(i)}
              onClick={() => pick(c.id)}
              className={cn("block w-full rounded-lg px-3 py-2 text-left", i === active && "bg-accent")}
            >
              <div className="flex items-baseline gap-4">
                <span className="min-w-0 flex-1 truncate">{c.title ?? "New chat"}</span>
                <time dateTime={new Date(c.updatedAt).toISOString()} title={separatorLabel(c.updatedAt)} className="shrink-0 text-13 text-muted-foreground tabular-nums">{lastUsedLabel(c.updatedAt)}</time>
              </div>
              {"snippet" in c && c.snippet && <div className="truncate text-13 text-muted-foreground">{c.snippet}</div>}
            </button>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
