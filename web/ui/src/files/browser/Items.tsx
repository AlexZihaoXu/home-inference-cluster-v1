// What is in a folder, on a phone: as icons in a grid, or as a list. Used for a chat's files, those of a pi session and artifacts.

import { WritingIcon } from "@/components/icons/WritingIcon";
import { sharpen } from "@/lib/tiny";
import { cn } from "@/lib/utils";
import { pieces } from "@/remote/finder";
import { Name } from "@/remote/Name";
import { ChevronRightIcon, FolderIcon } from "lucide-react";
import { memo, type ReactElement, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { Changes } from "../Changes";
import { iconOf } from "../FileIcon";
import { type Item, twoLines } from "./model";

export interface ItemsProps {
  items: readonly Item[];
  view: "icons" | "list";
  onOpen: (item: Item) => void;
  /** Its menu, around it, which opens when it's touched and held. */
  around?: (item: Item, el: ReactElement) => ReactElement;
  /** At the end of a row. */
  after?: (item: Item) => ReactNode;
  /** What was looked for: seen in the names. */
  words?: string;
  /** This one was asked for: it's in sight, and shows itself. */
  meant?: string | null;
}

/** With more than this, those out of sight aren't laid out. */
const ALL = 60;

export function Items({ items, view, onOpen, around, after, words, meant }: ItemsProps) {
  const area = useRef<HTMLUListElement>(null);
  const [room, setRoom] = useState<Room | null>(null);
  const icons = view === "icons";
  useLayoutEffect(() => {
    if (!icons) return;
    const read = () => {
      const el = area.current?.querySelector(".item-name");
      if (!el) return;
      const width = el.clientWidth, font = getComputedStyle(el).font;
      setRoom((r) => (r?.width === width && r.font === font ? r : { width, font }));
    };
    read();
    const size = new ResizeObserver(read);
    size.observe(area.current!);
    return () => size.disconnect();
  }, [icons, items.length > 0]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <ul ref={area} className={cn("items", icons ? "items-icons" : "items-list")} data-many={items.length > ALL || undefined}>
      {items.map((i) => {
        const el = (
          <li key={i.key} data-path={i.path} data-folder={i.folder || undefined} data-gone={i.gone || undefined} data-meant={i.path === meant || undefined} className="item">
            <button type="button" className="item-button" title={i.path} aria-disabled={i.gone || undefined} aria-label={icons ? [i.name, i.line].filter(Boolean).join(", ") : undefined} onClick={() => !i.gone && onOpen(i)}>
              {icons ? <InGrid i={i} room={room} /> : <InRow i={i} words={words} />}
            </button>
            {!icons && after?.(i)}
            {!icons && i.folder && <ChevronRightIcon className="item-chevron" aria-hidden />}
          </li>
        );
        return around ? <Kept key={i.key}>{around(i, el)}</Kept> : el;
      })}
    </ul>
  );
}
const Kept = ({ children }: { children: ReactElement }) => children;

function InGrid({ i, room }: { i: Item; room: Room | null }) {
  return (
    <>
      <span className="item-place"><Picture i={i} large /></span>
      <GridName name={i.name} room={room} />
      <span className="item-line">{i.gone ? "Deleted" : i.added || i.removed ? <Changes added={i.added} removed={i.removed} /> : i.line}{i.dot && <Dot folder={i.folder} />}</span>
    </>
  );
}
function InRow({ i, words }: { i: Item; words?: string }) {
  return (
    <>
      <span className="item-place"><Picture i={i} /></span>
      <span className="item-words">
        {words ? <span className="finder-name">{pieces(i.name, words).map((p, k) => (p.hit ? <b key={k}>{p.text}</b> : p.text))}</span> : <Name name={i.name} />}
        {(i.about ?? i.line) && <span className="item-line"><bdi>{i.about ?? i.line}</bdi></span>}
      </span>
      {i.dot && <Dot folder={i.folder} />}
      {i.gone ? <span className="item-said">Deleted</span> : <Changes added={i.added} removed={i.removed} />}
    </>
  );
}
const Dot = ({ folder }: { folder: boolean }) => <span className="item-dot" role="img" aria-label={folder ? "with files pi changed" : "changed by pi"} />;

// ---- its picture ----

/** A folder, a sheet of paper with the sign of its kind, or what is on it, if that is a picture. */
function Picture({ i, large }: { i: Item; large?: boolean }) {
  const [failed, setFailed] = useState(false);
  if (i.folder) return <FolderIcon className="item-folder" size={large ? 74 : 34} strokeWidth={large ? 1.75 : 1.5} absoluteStrokeWidth aria-hidden />;
  if (i.picture && !failed) return <img className="item-picture" src={i.picture} alt="" loading="lazy" decoding="async" draggable={false} onLoad={(e) => sharpen(e.currentTarget, null)} onError={() => setFailed(true)} />;
  const Icon = iconOf(i.path, i.upload);
  return <span className="item-paper">{i.busy ? <WritingIcon on className="item-sign" /> : <Icon className="item-sign" strokeWidth={1.6} aria-hidden />}</span>;
}

// ---- its name below an icon ----

interface Room { width: number; font: string }
let pen: CanvasRenderingContext2D | null = null;
const GridName = memo(function GridName({ name, room }: { name: string; room: Room | null }) {
  let lines: readonly string[] = [name];
  if (room && room.width > 0) {
    pen ??= document.createElement("canvas").getContext("2d");
    if (pen) {
      const p = pen;
      p.font = room.font;
      lines = twoLines(name, (text) => p.measureText(text).width <= room.width);
    }
  }
  return <span className="item-name">{lines.map((l, k) => <span key={k}>{l}</span>)}</span>;
});
