// A file of the user as a small card: in the message box before it's sent (with its progress, or what went wrong), and in the
// message after.

import type { UploadView } from "@/lib/api";
import { cn } from "@/lib/utils";
import { XIcon } from "lucide-react";
import type { ComponentProps } from "react";
import { FileTile } from "./FileIcon";
import { fileSize, nameOf } from "./model";
import "./files.css";

export function FileChip({ path, size, upload, progress, error, line: said, open, onOpen, onRemove, ...more }: {
  path: string;
  size: number;
  upload?: UploadView;
  /** 0 to 1 while it's being sent; null when it's there. */
  progress?: number | null;
  error?: string;
  /** What stands below its name, if not its size. */
  line?: string;
  /** The panel shows it. */
  open?: boolean;
  /** With an error: tries again. */
  onOpen?: () => void;
  onRemove?: () => void;
} & Omit<ComponentProps<"div">, "children">) {
  const name = nameOf(path);
  const sending = progress !== undefined && progress !== null && !error;
  const line = error ? error : said ? said : sending ? (progress < 1 ? `${Math.round(progress * 100)}% of ${fileSize(size)}` : "Reading…") : `${upload ? `${upload.label}, ` : ""}${fileSize(size)}`;
  return (
    <div {...more} className="file-chip" data-open={open || undefined} data-error={error ? true : undefined}>
      <button type="button" className="file-card-button" disabled={!onOpen || sending} aria-pressed={open} aria-label={error ? `Try ${name} again` : open ? `Close ${name}` : `Open ${name}`} onClick={onOpen} />
      <FileTile path={path} upload={upload} small />
      <span className="file-chip-text">
        <span className="file-chip-name" title={name}>{name}</span>
        <span className={cn("file-chip-line", error && "text-destructive")} title={error ?? upload?.about} role={sending ? "status" : undefined}>{line}</span>
      </span>
      {onRemove && (
        <button type="button" className="file-chip-remove" aria-label={`Remove ${name}`} onClick={onRemove}>
          <XIcon className="size-3" />
        </button>
      )}
      {sending && <span className="file-chip-bar" style={{ transform: `scaleX(${progress})` }} aria-hidden />}
    </div>
  );
}
