// One artifact in the panel: Preview or Code, its versions with where each came from, and what can be done with it.

import { MENU_ITEM } from "@/components/ChatMenu";
import { ScrollFade } from "@/components/ScrollFade";
import { Button } from "@/components/ui/button";
import { MessageResponse } from "@/components/ai-elements/message";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Changes } from "@/files/Changes";
import { CodeText, CopyTool, Drawing, More, Page, ShareMark, ToList, Tool, ViewSwitch } from "@/files/FileView";
import { hasPreview, kindOf } from "@/files/model";
import { saveFile, useText } from "@/files/text";
import { separatorLabel } from "@/lib/time";
import { cn } from "@/lib/utils";
import { useArtifactSharing } from "@/share/use-share";
import { useApp } from "@/state";
import { ArrowLeftIcon, CheckIcon, ChevronDownIcon, DownloadIcon, EllipsisIcon, PencilIcon, RotateCwIcon, Trash2Icon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Doing } from "./ArtifactsPanel";
import { artifacts } from "./calls";
import { changed, nowSeen, pickVersion } from "./live";
import { sourceAfter, sourceParts } from "./model";
import type { Artifact, ArtifactVersion } from "./types";

export interface ArtifactViewProps {
  id: string;
  /** Null: the current version. */
  n: number | null;
  /** From the list; null: not known, or it's gone. */
  artifact: Artifact | null;
  /** The list is here. */
  known: boolean;
  compact: boolean;
  start: (d: Doing) => void;
  onGo: (to: string) => void;
  onList: () => void;
  onClose: () => void;
}

export function ArtifactView({ id, n, artifact, known, compact, start, onGo, onList, onClose }: ArtifactViewProps) {
  const { notify } = useApp();
  // What was seen stays while the panel slides out, or the connection comes back.
  const last = useRef(artifact);
  if (artifact) last.current = artifact;
  const a = artifact ?? (known ? null : last.current);
  const [asked, setAsked] = useState(false);
  const [reloads, setReloads] = useState(0);
  const versions = useVersions(id, a);
  const current = a?.version ?? null;
  const at = n ?? current;
  const old = at !== null && current !== null && at !== current;
  const version = versions?.find((v) => v.n === at) ?? (a && at === a.version ? a.latest : null);
  // A page may have been a document in an older version.
  const name = version?.name ?? a?.name ?? "";
  const preview = hasPreview(name);
  const code = asked || !preview;
  useEffect(() => {
    // The current one goes along when there is a newer one.
    if (n !== null && n === current) pickVersion(null);
    if (n === null && current !== null) nowSeen(id, current);
  }, [id, n, current]);
  const { loaded, error, retry } = useText(a && at !== null && (version || versions) ? `${id}@${at}` : null, () => artifacts.text(id, at!));
  // (The text before stays until the next is there, but not as something else than it is.)
  const shown = useRef("");
  if (loaded && loaded.id === `${id}@${at}`) shown.current = name;
  const text = loaded && shown.current === name ? loaded.text : null;
  const share = useArtifactSharing(id, a);
  const canReload = kindOf(name) === "page" && !code;
  const reload = canReload ? () => setReloads((x) => x + 1) : null;
  const back = compact ? <Tool label="Back" big onClick={onClose}><ArrowLeftIcon className="size-5" /></Tool> : <ToList label="All artifacts" onList={onList} />;
  const viewSwitch = a && preview && <ViewSwitch code={code} disabled={false} compact={compact} onCode={setAsked} />;
  const change = a ? [{ label: "Rename", Icon: PencilIcon, onSelect: () => start({ what: "rename", artifact: a }) }, { label: "Delete", Icon: Trash2Icon, red: true, onSelect: () => start({ what: "delete", artifact: a }) }] : [];

  return (
    <div className="file-view" data-compact={compact || undefined}>
      <header className="file-head">
        {back}
        {!compact && viewSwitch}
        <div className="file-name">
          <span className="file-name-title" title={name}>{a?.title ?? "Artifact"}</span>
          {a && at !== null && <VersionMenu versions={versions?.length ? versions : [a.latest]} at={at} current={a.version} compact={compact} onPick={(v) => pickVersion(v === a.version ? null : v)} />}
        </div>
        {compact ? (
          a && <>{viewSwitch}<More text={text} name={name} reload={reload} share={share} items={change} /></>
        ) : (
          <>
            {reload && <Tool label="Start again" onClick={reload}><RotateCwIcon className="size-4" /></Tool>}
            {a && (
              <>
                <CopyTool text={text} />
                <Tool label="Download" disabled={text === null} onClick={() => text !== null && void saveFile(name, text)}><DownloadIcon className="size-4" /></Tool>
                <Tool label={share.on ? "Shared" : "Share"} disabled={share.disabled} onClick={share.open}><ShareMark on={share.on} /></Tool>
                <Else items={change} />
              </>
            )}
            <Tool label="Close" onClick={onClose}><XIcon className="size-[18px]" /></Tool>
          </>
        )}
      </header>
      {a && version && <From v={version} onGo={onGo} />}
      <OldBar at={at} of={current} open={old} onRestore={() => artifacts.restore(id, at!).then((r) => {
        changed(r.artifact);
        pickVersion(null);
      }, (err: Error) => notify(err.message))} />
      {share.window}
      <div className="file-body">
        {!a ? (known ? <p className="file-note text-muted-foreground">This artifact isn&apos;t here any more.</p> : <Wait />)
          : error ? (
            <div className="file-note">
              <p>Couldn&apos;t load this version: {error}</p>
              <Button variant="outline" className="h-9 rounded-full px-4" onClick={retry}>Try again</Button>
            </div>
          ) : text === null ? <Wait />
          : code ? <CodeText path={name} text={text} />
          : kindOf(name) === "page" ? <Page key={`${loaded!.id}-${reloads}`} chatId={`artifact ${id}`} incognito={false} path={name} id={loaded!.id} html={text} onEscape={compact ? onClose : undefined} onCode={() => setAsked(true)} />
          : kindOf(name) === "drawing" ? <Drawing text={text} name={a.title} />
          : <div className="thin-scroll file-scroll"><div className="file-doc text-content"><MessageResponse>{text}</MessageResponse></div></div>}
      </div>
    </div>
  );
}

const Wait = () => <div className="file-wait"><span className="pending-dot" aria-label="Loading" /></div>;

/** All versions, the newest first; asked for again when something changed. */
function useVersions(id: string, a: Artifact | null): ArtifactVersion[] | null {
  const [versions, setVersions] = useState<ArtifactVersion[] | null>(null);
  const there = a !== null;
  useEffect(() => {
    if (!there) return;
    let gone = false;
    // (Without them the current one can still be seen.)
    artifacts.get(id).then((r) => !gone && setVersions(r.versions), () => !gone && setVersions((v) => v ?? []));
    return () => {
      gone = true;
    };
  }, [id, there, a?.version, a?.updatedAt]);
  return versions;
}

/** Where the version that is seen came from, with a way there, and what changed in it. */
function From({ v, onGo }: { v: ArtifactVersion; onGo: (to: string) => void }) {
  return (
    <p className="artifact-from">
      <span title={separatorLabel(v.at)}>
        {sourceParts(v.source).map((p, i) => p.to
          ? <a key={i} href={p.to} title={p.text} onClick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
            e.preventDefault();
            onGo(p.to!);
          }}>{p.text}</a>
          : <span key={i}>{p.text}</span>)}
        , {separatorLabel(v.at).replace(/^(Today|Yesterday)/, (w) => w.toLowerCase())}
      </span>
      {v.note && <span className="artifact-note" title={v.note}>{v.note}</span>}
    </p>
  );
}

/** What it says stays while it folds away. */
function OldBar({ at, of, open, onRestore }: { at: number | null; of: number | null; open: boolean; onRestore: () => Promise<void> }) {
  const [sending, setSending] = useState(false);
  const kept = useRef("");
  if (open) kept.current = `Version ${at} of ${of}`;
  return (
    <div className="file-bar" data-open={open} inert={!open}>
      <div>
        <div className="file-bar-row">
          <span className="min-w-0 flex-1 truncate">{kept.current}</span>
          <Button variant="outline" className="file-bar-button bg-transparent" disabled={sending} onClick={() => { setSending(true); void onRestore().finally(() => setSending(false)); }}>Restore</Button>
          <Button variant="ghost" className="file-bar-button" onClick={() => pickVersion(null)}>Latest</Button>
        </div>
      </div>
    </div>
  );
}

function VersionMenu({ versions, at, current, compact, onPick }: { versions: readonly ArtifactVersion[]; at: number; current: number; compact: boolean; onPick: (n: number) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className="file-version" aria-label={`Version ${at}, choose another`}>
          {compact ? `Version ${at}` : `v${at}`}
          <ChevronDownIcon className="size-3.5" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" collisionPadding={8} className="w-[320px] max-w-[calc(100vw-16px)] overflow-hidden rounded-2xl p-0" onCloseAutoFocus={(e) => e.preventDefault()}>
        <ScrollFade from="from-popover" className="max-h-[min(50dvh,420px)] p-1.5">
          <div>
            {versions.map((v) => (
              <DropdownMenuItem key={v.n} className={cn("cursor-pointer gap-2 rounded-[10px] px-2.5", compact ? "min-h-[48px]" : "py-1.5")} onSelect={() => onPick(v.n)}>
                <span className="min-w-0 flex-1">
                  <span className="block text-[14px] leading-5">Version {v.n}{v.n === current && <span className="text-muted-foreground">, current</span>}</span>
                  {v.note && <span className="block truncate text-[13px] leading-[18px]" title={v.note}>{v.note}</span>}
                  <span className="block truncate text-[13px] leading-[18px] text-muted-foreground">{separatorLabel(v.at)}, {sourceAfter(v.source)}</span>
                </span>
                <Changes bars added={v.added} removed={v.removed} />
                {v.n === at && <CheckIcon className="size-4" />}
              </DropdownMenuItem>
            ))}
          </div>
        </ScrollFade>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** What is rarely needed, by a button at the end of the bar. */
function Else({ items }: { items: ReadonlyArray<{ label: string; Icon: typeof PencilIcon; red?: boolean; onSelect: () => void }> }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" className="size-9 shrink-0 text-muted-foreground hover:text-foreground" aria-label="More"><EllipsisIcon className="size-4" /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-44 rounded-2xl p-1.5" onCloseAutoFocus={(e) => e.preventDefault()}>
        {items.map(({ label, Icon, red, onSelect }) => (
          <DropdownMenuItem key={label} className={cn(MENU_ITEM, red && "text-destructive focus:text-destructive [&_svg]:!text-destructive")} onSelect={onSelect}><Icon />{label}</DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
