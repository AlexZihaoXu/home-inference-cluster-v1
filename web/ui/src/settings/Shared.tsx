// Settings, "Shared links": every file and artifact one shares, and turning each off.

import { FormError } from "@/components/fields";
import { MENU_ITEM } from "@/components/ChatMenu";
import { useCopy } from "@/components/CopyCode";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useArtifacts } from "@/artifacts/live";
import type { Artifact } from "@/artifacts/types";
import { nameOf } from "@/files/model";
import { FileTile } from "@/files/FileIcon";
import "@/files/files.css";
import { linkOf, type ListedShare, reach, shares, type Subject } from "@/share/data";
import { ShareWindow } from "@/share/ShareWindow";
import { useApp } from "@/state";
import { CheckIcon, CopyIcon, EllipsisIcon, ExternalLinkIcon, LibraryIcon, MessageCircleIcon, UsersRoundIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { PILL } from "./Row";

const nameFor = (s: ListedShare) => (s.artifact ? s.artifact.title : s.title || nameOf(s.path));
/** With the artifact as it is by now. */
const asNow = (s: ListedShare, a: Artifact): ListedShare => (s.artifact ? { ...s, artifact: { id: a.id, title: a.title, name: a.name, version: a.version } } : s);

export function SharedSettings() {
  const [all, setList] = useState<ListedShare[] | null>(null);
  // An artifact can change or be deleted meanwhile, by pi or on another page, and its link goes with it.
  const artifacts = useArtifacts(!!all?.some((s) => s.artifact));
  const list = all && (artifacts ? all.flatMap((s) => {
    const a = s.artifact && artifacts.find((x) => x.id === s.artifact.id);
    return s.artifact ? (a ? [asNow(s, a)] : []) : [s];
  }) : all);
  const [publicLinks, setPublicLinks] = useState(true);
  const [error, setError] = useState<string>();
  /** In the window, also while it closes. */
  const [chosen, setChosen] = useState<ListedShare | null>(null);
  /** Of a file: the version the chat has now, if it's known. */
  const [now, setNow] = useState<string | null>(null);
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
      if (s.artifact) {
        const r = await shares.ofArtifact(s.artifact.id);
        if (r.share?.id !== s.id) return void load();
        setPublicLinks(r.publicLinks);
        setChosen(r.share);
      } else {
        const r = await shares.ofChat(s.chatId);
        const found = r.shares.find((x) => x.id === s.id);
        if (!found) return void load();
        setPublicLinks(r.publicLinks);
        setNow(found.now);
        setChosen({ ...s, ...found });
      }
      setOpen(true);
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const row = chosen && (list?.find((s) => s.id === chosen.id) ?? null);
  const it = row ?? chosen;
  // (Turned off in the window, it can be shared again there; but not when it's deleted.)
  const there = !it?.artifact || !artifacts || artifacts.some((a) => a.id === it.artifact.id);
  const of: Subject | null = !it ? null : it.artifact ? { kind: "artifact", id: it.artifact.id, title: it.artifact.title, version: it.artifact.version } : { kind: "file", chatId: it.chatId, file: now ?? it.file };
  if (!list) return <FormError>{error}</FormError>;
  return (
    <div className="animate-in duration-150 fade-in-0 motion-reduce:animate-none">
      {error && <div className="mb-3"><FormError>{error}</FormError></div>}
      {list.length === 0 ? (
        <p className="border-t pt-[14px] text-sm leading-5 text-muted-foreground">You don&apos;t share anything. Open a file or an artifact and press Share.</p>
      ) : (
        <ul>
          {list.map((s) => <Line key={s.id} share={s} publicLinks={publicLinks} onOff={() => off(s)} onChange={() => void change(s)} />)}
        </ul>
      )}
      {chosen && it && of && (
        <ShareWindow
          open={open && there}
          onClose={() => setOpen(false)}
          name={nameFor(it)}
          of={of}
          share={row}
          publicLinks={publicLinks}
          onShare={(share) => {
            if (!share) return setList((l) => l && l.filter((x) => x.id !== chosen.id));
            const row = { ...chosen, ...share } as ListedShare;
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
      <FileTile path={s.artifact ? s.artifact.name : s.path} small />
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm leading-5 font-medium" title={name}>{name}</div>
        <div className="mt-0.5 truncate text-[13px] leading-[18px] text-muted-foreground">{reach(s, publicLinks)}{s.artifact && s.version !== null && `, stays on version ${s.version}`}</div>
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
          {s.artifact ? (
            <DropdownMenuItem className={MENU_ITEM} onSelect={() => navigate(`/artifacts/${s.artifact.id}`)}>
              <LibraryIcon />
              Open the artifact
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem className={MENU_ITEM} onSelect={() => navigate(`/c/${s.chatId}`)}>
              <MessageCircleIcon />
              <span className="max-w-[220px] truncate">{s.chat ? `Go to “${s.chat}”` : "Go to the chat"}</span>
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  );
}
