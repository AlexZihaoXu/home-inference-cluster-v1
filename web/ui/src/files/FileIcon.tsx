import { cn } from "@/lib/utils";
import type { UploadView } from "@/lib/api";
import { BinaryIcon, BoxesIcon, FileArchiveIcon, FileCodeIcon, FileTextIcon, FolderIcon, FolderOpenIcon, ImageIcon, PanelsTopLeftIcon, ShapesIcon, StickyNoteIcon, TableIcon, Trash2Icon } from "lucide-react";
import { useRef } from "react";
import { kindOf, type Kind } from "./model";
import { WritingIcon } from "@/components/icons/WritingIcon";

const ICONS: Record<Kind, typeof FileTextIcon> = { page: PanelsTopLeftIcon, document: FileTextIcon, drawing: ShapesIcon, table: TableIcon, code: FileCodeIcon, text: StickyNoteIcon };

/** Of an uploaded file that isn't text, by what its bytes say. */
const byLabel = (u: UploadView) =>
  u.way === "picture" || /picture|icon/i.test(u.label) ? ImageIcon : /archive|gzip|xz|bzip|zstandard/i.test(u.label) ? FileArchiveIcon : /workbook|spreadsheet|table/i.test(u.label) ? TableIcon
    : /pdf|document|slides|book/i.test(u.label) ? FileTextIcon : /program|app|package/i.test(u.label) ? BoxesIcon : BinaryIcon;

/** The icon of a file that isn't a folder. */
export const iconOf = (path: string, upload?: UploadView) => (upload && upload.way !== "text" ? byLabel(upload) : ICONS[kindOf(path)]);

/** A file's icon alone, for rows with little room. */
export function FileGlyph({ path, folder, open, picture, className }: { path: string; folder?: boolean; open?: boolean; picture?: boolean; className?: string }) {
  const Icon = folder ? (open ? FolderOpenIcon : FolderIcon) : picture ? ImageIcon : ICONS[kindOf(path)];
  return <Icon className={className} strokeWidth={1.75} aria-hidden />;
}

/** A file's icon on its tile. `busy`: it's being written; then a pen writes in its place. */
export function FileTile({ path, upload, folder, busy, trash, small }: { path: string; upload?: UploadView; folder?: boolean; busy?: boolean; trash?: boolean; small?: boolean }) {
  const Icon = trash ? Trash2Icon : folder ? FolderIcon : iconOf(path, upload);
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
