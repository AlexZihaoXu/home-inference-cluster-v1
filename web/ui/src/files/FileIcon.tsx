import { cn } from "@/lib/utils";
import { FileCodeIcon, FileTextIcon, PanelsTopLeftIcon, ShapesIcon, StickyNoteIcon, TableIcon, Trash2Icon } from "lucide-react";
import { useRef } from "react";
import { kindOf, type Kind } from "./model";
import { WritingIcon } from "@/components/icons/WritingIcon";

const ICONS: Record<Kind, typeof FileTextIcon> = { page: PanelsTopLeftIcon, document: FileTextIcon, drawing: ShapesIcon, table: TableIcon, code: FileCodeIcon, text: StickyNoteIcon };

/** A file's icon on its tile. `busy`: it's being written; then a pen writes in its place. */
export function FileTile({ path, busy, trash, small }: { path: string; busy?: boolean; trash?: boolean; small?: boolean }) {
  const Icon = trash ? Trash2Icon : ICONS[kindOf(path)];
  const wrote = useRef(false); // the pen stays to fade out
  if (busy) wrote.current = true;
  const size = small ? "size-4" : "size-[18px]";
  return (
    <span className={cn("file-tile", small && "file-tile-small", busy && "file-tile-busy")} aria-hidden>
      <Icon className={size} strokeWidth={1.75} />
      {wrote.current && <WritingIcon on={busy} className={cn("writing-icon", size)} />}
    </span>
  );
}
