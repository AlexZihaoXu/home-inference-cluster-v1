import { cn } from "@/lib/utils";
import { FileCodeIcon, FileTextIcon, PanelsTopLeftIcon, ShapesIcon, StickyNoteIcon, TableIcon, Trash2Icon } from "lucide-react";
import { kindOf, type Kind } from "./model";

const ICONS: Record<Kind, typeof FileTextIcon> = { page: PanelsTopLeftIcon, document: FileTextIcon, drawing: ShapesIcon, table: TableIcon, code: FileCodeIcon, text: StickyNoteIcon };

/** A file's icon on its tile. `busy`: it's being written. */
export function FileTile({ path, busy, trash, small }: { path: string; busy?: boolean; trash?: boolean; small?: boolean }) {
  const Icon = trash ? Trash2Icon : ICONS[kindOf(path)];
  return (
    <span className={cn("file-tile", small && "file-tile-small", busy && "file-tile-busy")} aria-hidden>
      <Icon className={small ? "size-4" : "size-[18px]"} strokeWidth={1.75} />
    </span>
  );
}
