// The person's artifacts in the panel beside the page, the same in chats and in Code: the list of all, and one of them with its
// versions and where each came from. It looks like a chat's files (files/FilesPanel.tsx, files/FileView.tsx).

import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Input } from "@/components/ui/input";
import { PanelButton } from "@/components/PanelButton";
import { NameDialog } from "@/files/FileActions";
import { FileTile } from "@/files/FileIcon";
import { EntryMenu, FileMenuButton, type Act } from "@/files/FileMenu";
import { Tool } from "@/files/FileView";
import "@/files/files.css";
import { LABELS, type Entry } from "@/files/menu";
import { PanelHost } from "@/files/panel-host";
import { loadOnce, saveFile } from "@/files/text";
import { copyTextLater } from "@/lib/clipboard";
import { lastUsedLabel, separatorLabel } from "@/lib/time";
import { useArtifactSharing } from "@/share/use-share";
import { useApp } from "@/state";
import { ArrowLeftIcon, LibraryIcon, SearchIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import "./artifacts.css";
import { ArtifactView } from "./ArtifactView";
import { artifacts } from "./calls";
import { changed, closeArtifacts, gone, openArtifact, openList, useArtifacts, useArtifactTrouble, usePanel } from "./live";
import { found, sourceAfter } from "./model";
import type { Artifact } from "./types";

/** Always at the same place, whatever is open. */
export function ArtifactsButton() {
  const { open } = usePanel();
  return <PanelButton label="Artifacts" open={open} icon={<LibraryIcon className="size-[18px] shrink-0" aria-hidden />} onClick={() => (open ? closeArtifacts() : openList())} />;
}

/** "/artifacts/ID" is where an artifact can be opened from elsewhere, such as pi: the start page with it beside. */
const ADDRESS = /^\/artifacts(?:\/(\w{1,64}))?\/?$/;

export type Doing = { what: "rename" | "delete" | "share"; artifact: Artifact } | null;

export function ArtifactsPanel() {
  const { path, navigate } = useApp();
  const panel = usePanel();
  const list = useArtifacts(panel.open);
  const [doing, setDoing] = useState<Doing>(null);
  useEffect(() => {
    const at = ADDRESS.exec(path);
    if (!at) return;
    navigate("/", true);
    if (at[1]) openArtifact({ id: at[1], n: null });
    else openList();
  }, [path, navigate]);
  /** To a chat or a session. On a phone the panel lies over it, and has an entry of its own in the browser's history: this takes its place. */
  const go = (to: string, compact: boolean) => {
    navigate(to, compact);
    if (compact) closeArtifacts();
  };
  const shown = panel.shown;
  const artifact = shown ? (list?.find((a) => a.id === shown.id) ?? null) : null;
  return (
    <>
      <PanelHost open={panel.open} label={artifact?.title ?? "Artifacts"} onClose={closeArtifacts}>
        {(compact) => shown
          ? <ArtifactView key={shown.id} id={shown.id} n={shown.n} artifact={artifact} known={list !== null} compact={compact} start={setDoing} onGo={(to) => go(to, compact)} onList={openList} onClose={compact && panel.listed ? openList : closeArtifacts} />
          : <List list={list} compact={compact} start={setDoing} />}
      </PanelHost>
      <Windows doing={doing} list={list} onClose={() => setDoing(null)} />
    </>
  );
}

const ENTRIES = (["open", "download", "copy-text", "share", "rename"] as const).map((entry: Entry) => ({ entry, label: LABELS[entry] }));
const MENU = [ENTRIES, [{ entry: "delete" as const, label: LABELS.delete }]];
const textOf = (a: Artifact) => loadOnce(`${a.id}@${a.version}`, () => artifacts.text(a.id, a.version));

/** With more than this there is a field to search them. */
const MANY = 8;

function List({ list, compact, start }: { list: Artifact[] | null; compact: boolean; start: (d: Doing) => void }) {
  const { notify } = useApp();
  const trouble = useArtifactTrouble();
  const [query, setQuery] = useState("");
  const rows = list && found(list, query);
  const act = (a: Artifact): Act => (entry, copy, leads) => {
    switch (entry) {
      case "open": return openArtifact({ id: a.id, n: null }, true);
      case "download": return void textOf(a).then((text) => saveFile(a.name, text), (err: Error) => notify(err.message));
      case "copy-text": return copy(copyTextLater(textOf(a)));
      case "rename": case "delete": case "share":
        leads();
        return start({ what: entry, artifact: a });
    }
  };
  return (
    <div className="file-view" data-compact={compact || undefined}>
      <header className="file-head">
        {compact && <Tool label="Back" big onClick={closeArtifacts}><ArrowLeftIcon className="size-5" /></Tool>}
        <div className="file-name"><span className="file-name-title">Artifacts</span></div>
        {!compact && <Tool label="Close" onClick={closeArtifacts}><XIcon className="size-[18px]" /></Tool>}
      </header>
      <div className="file-body">
        <div className="thin-scroll file-scroll tree">
          {list && (list.length > MANY || query) && (
            <label className="artifact-search">
              <SearchIcon className="size-4" aria-hidden />
              <Input className="h-9 pl-9" value={query} maxLength={200} placeholder="Search" aria-label="Search artifacts" onChange={(e) => setQuery(e.target.value)} />
            </label>
          )}
          {rows && (
            <ul>
              {rows.map((a) => (
                <EntryMenu key={a.id} groups={MENU} act={act(a)} button={compact ? "large" : "small"}>
                  <li className="tree-row">
                    <button type="button" className="tree-button" title={`${a.name}, version ${a.version}, ${separatorLabel(a.updatedAt)}`} onClick={() => openArtifact({ id: a.id, n: null }, true)}>
                      <FileTile path={a.name} small={!compact} />
                      <span className="min-w-0 flex-1">
                        <span className="tree-name">{a.title}</span>
                        <span className="tree-line">{lastUsedLabel(a.updatedAt)}, {sourceAfter(a.latest.source)}</span>
                      </span>
                    </button>
                    <FileMenuButton name={a.title} />
                  </li>
                </EntryMenu>
              ))}
            </ul>
          )}
          {list && !list.length ? <Empty /> : rows && !rows.length ? <p className="file-note text-muted-foreground">Nothing found.</p> : null}
          {!list && (trouble ? <p className="file-note text-muted-foreground">{trouble}</p> : <div className="file-wait"><span className="pending-dot" aria-label="Loading" /></div>)}
        </div>
      </div>
    </div>
  );
}

const Empty = () => (
  <div className="file-note">
    <LibraryIcon className="size-7 text-muted-foreground" strokeWidth={1.5} aria-hidden />
    <p className="max-w-[300px] text-balance text-muted-foreground">Pages, documents and other texts to keep, from any chat or pi session. Ask for one as an artifact, or choose Save to artifacts on a file.</p>
  </div>
);

/** The window of the Share button, without the artifact being open. */
function ShareHere({ id, artifact, onClose }: { id: string; artifact: Artifact | null; onClose: () => void }) {
  const share = useArtifactSharing(id, artifact, onClose);
  const open = useRef(share.open);
  useEffect(() => open.current(), []);
  return <>{share.window}</>;
}

function Windows({ doing, list, onClose }: { doing: Doing; list: Artifact[] | null; onClose: () => void }) {
  const { notify } = useApp();
  const removing = doing?.what === "delete" ? doing.artifact : null;
  // Its words stay while it closes.
  const last = useRef(removing);
  if (removing) last.current = removing;
  const it = last.current;
  const failed = (err: Error) => {
    notify(err.message);
    return false;
  };
  const remove = (a: Artifact) => artifacts.remove(a.id).then(() => {
    gone(a.id);
    openList();
  }, failed);
  return (
    <>
      {doing?.what === "rename" && (
        <NameDialog
          title="Rename artifact" about="Its title in your list." start={doing.artifact.title} action="Save" onClose={onClose}
          onName={(title) => (title === doing.artifact.title ? Promise.resolve(true) : artifacts.rename(doing.artifact.id, title).then((r) => (changed(r.artifact), true), failed))}
        />
      )}
      {doing?.what === "share" && <ShareHere key={doing.artifact.id} id={doing.artifact.id} artifact={list ? (list.find((a) => a.id === doing.artifact.id) ?? null) : doing.artifact} onClose={onClose} />}
      <AlertDialog open={!!removing} onOpenChange={(o) => !o && onClose()}>
        <AlertDialogContent className="rounded-2xl sm:max-w-md">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete artifact?</AlertDialogTitle>
            <AlertDialogDescription>
              This deletes <strong className="font-semibold text-foreground">{it?.title}</strong>{it && it.version > 1 ? " and all its versions" : ""}. It can&apos;t be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="rounded-full">Cancel</AlertDialogCancel>
            <AlertDialogAction className="rounded-full bg-destructive-solid text-white hover:bg-destructive-solid/90" onClick={() => removing && void remove(removing)}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
