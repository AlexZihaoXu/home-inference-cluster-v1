// Settings, "Shared links": every file one shares, and turning each off.

import { FormError } from "@/components/fields";
import { MENU_ITEM } from "@/components/ChatMenu";
import { useCopy } from "@/components/CopyCode";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { nameOf } from "@/files/model";
import { FileTile } from "@/files/FileIcon";
import "@/files/files.css";
import { type ChatShare, linkOf, type ListedShare, reach, shares } from "@/share/data";
import { ShareWindow } from "@/share/ShareWindow";
import { useApp } from "@/state";
import { CheckIcon, CopyIcon, EllipsisIcon, ExternalLinkIcon, MessageCircleIcon, UsersRoundIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { PILL } from "./Row";

const nameFor = (s: Pick<ListedShare, "title" | "path">) => s.title || nameOf(s.path);

export function SharedSettings() {
  const [list, setList] = useState<ListedShare[] | null>(null);
  const [publicLinks, setPublicLinks] = useState(true);
  const [error, setError] = useState<string>();
  /** In the window, also while it closes. */
  const [chosen, setChosen] = useState<ListedShare | null>(null);
  const [now, setNow] = useState<ChatShare | null>(null);
  const [open, setOpen] = useState(false);

  const load = useCallback(
    () => shares.all().then((r) => {
      setList(r.shares);
      setPublicLinks(r.publicLinks);
    }, (err: Error) => setError(err.message)),
    [],
  );
  useEffect(() => void load(), [load]);

  const off = async (s: ListedShare) => {
    setError(undefined);
    try {
      await shares.end(s.id);
      setList((l) => l && l.filter((x) => x.id !== s.id));
    } catch (err) {
      setError((err as Error).message);
      await load();
    }
  };
  const change = async (s: ListedShare) => {
    setError(undefined);
    try {
      const r = await shares.ofChat(s.chatId);
      const found = r.shares.find((x) => x.id === s.id);
      if (!found) return void load();
      setPublicLinks(r.publicLinks);
      setNow(found);
      setChosen({ ...s, ...found });
      setOpen(true);
    } catch (err) {
      setError((err as Error).message);
    }
  };
  if (!list) return <FormError>{error}</FormError>;
  return (
    <div className="animate-in duration-150 fade-in-0 motion-reduce:animate-none">
      {error && <div className="mb-3"><FormError>{error}</FormError></div>}
      {list.length === 0 ? (
        <p className="border-t pt-[14px] text-sm leading-5 text-muted-foreground">You don&apos;t share anything. Open an artifact in a chat and press Share.</p>
      ) : (
        <ul>
          {list.map((s) => <Line key={s.id} share={s} publicLinks={publicLinks} onOff={() => off(s)} onChange={() => void change(s)} />)}
        </ul>
      )}
      {chosen && (
        <ShareWindow
          open={open}
          onClose={() => setOpen(false)}
          chatId={chosen.chatId}
          name={nameFor(chosen)}
          file={now?.now ?? chosen.file}
          share={list.find((s) => s.id === chosen.id) ?? null}
          publicLinks={publicLinks}
          onShare={(share) => {
            if (!share) return setList((l) => l && l.filter((x) => x.id !== chosen.id));
            const row = { ...chosen, ...share };
            setChosen(row);
            // Turned off and on again in the window: a new link.
            setList((l) => l && (l.some((x) => x.id === row.id) ? l.map((x) => (x.id === row.id ? row : x)) : [row, ...l]));
          }}
          onStale={() => void load()}
        />
      )}
    </div>
  );
}

function Line({ share: s, publicLinks, onOff, onChange }: { share: ListedShare; publicLinks: boolean; onOff: () => Promise<void>; onChange: () => void }) {
  const { navigate } = useApp();
  const [copied, copy] = useCopy();
  const [menu, setMenu] = useState(false);
  const [going, setGoing] = useState(false);
  useEffect(() => {
    if (copied !== "ok") return;
    const t = setTimeout(() => setMenu(false), 700);
    return () => clearTimeout(t);
  }, [copied]);
  const name = nameFor(s);
  return (
    <li className="flex min-h-[67px] items-center gap-3 border-t py-[14px]">
      <FileTile path={s.path} small />
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm leading-5 font-medium" title={name}>{name}</div>
        <div className="mt-0.5 truncate text-[13px] leading-[18px] text-muted-foreground">{reach(s, publicLinks)}</div>
      </div>
      <Button
        variant="outline"
        className={PILL}
        aria-label={`Turn off the link to ${name}`}
        disabled={going}
        onClick={() => {
          setGoing(true);
          void onOff().finally(() => setGoing(false));
        }}
      >
        Turn off
      </Button>
      <DropdownMenu open={menu} onOpenChange={setMenu}>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-sm" aria-label={`Options for ${name}`} className="-ml-1.5 shrink-0 text-muted-foreground data-[state=open]:bg-accent">
            <EllipsisIcon />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-48 rounded-2xl p-1.5">
          <DropdownMenuItem className={MENU_ITEM} onSelect={onChange}>
            <UsersRoundIcon />
            Who can open it
          </DropdownMenuItem>
          <DropdownMenuItem className={MENU_ITEM} onSelect={(e) => { e.preventDefault(); copy(linkOf(s)); }}>
            {copied === "ok" ? <CheckIcon /> : <CopyIcon />}
            {copied === "ok" ? "Copied" : copied === "fail" ? "Couldn't copy" : "Copy link"}
          </DropdownMenuItem>
          <DropdownMenuItem className={MENU_ITEM} asChild>
            <a href={linkOf(s)} target="_blank" rel="noopener noreferrer">
              <ExternalLinkIcon />
              Open the link
            </a>
          </DropdownMenuItem>
          <DropdownMenuItem className={MENU_ITEM} onSelect={() => navigate(`/c/${s.chatId}`)}>
            <MessageCircleIcon />
            <span className="max-w-[220px] truncate">{s.chat ? `Go to “${s.chat}”` : "Go to the chat"}</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  );
}
