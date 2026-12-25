// What a message box shows of files, in the chat and on the Code page: an image that goes along, and the hint while files are
// dragged over the page.

import { sharpen } from "@/lib/tiny";
import { cn } from "@/lib/utils";
import { FilePlusIcon, LoaderIcon, XIcon } from "lucide-react";
import type { ComponentProps } from "react";
import { createPortal } from "react-dom";

/** An image in the box. Without `src` it's being prepared; `waits`: it can't be sent yet. */
export function ImageTile({ src, waits, onShow, onRemove, ...more }: { src: string; waits: boolean; onShow: () => void; onRemove: () => void } & Omit<ComponentProps<"div">, "children" | "className">) {
  return (
    <div {...more} className="has-menu relative size-16 overflow-hidden rounded-xl border bg-muted data-[state=open]:ring-[3px] data-[state=open]:ring-ring/50">
      {src ? (
        <button type="button" aria-label="Show the image large" onClick={onShow} className="block size-full outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
          <img src={src} alt="" onLoad={(e) => sharpen(e.currentTarget, null)} className={cn("size-full object-cover", waits && "opacity-50")} />
        </button>
      ) : (
        <div className="size-full animate-pulse bg-muted" aria-label="Preparing image" />
      )}
      {waits && <LoaderIcon className="absolute inset-0 m-auto size-4 animate-spin" />}
      <button type="button" aria-label="Remove image" onClick={onRemove} className="absolute top-1 right-1 flex size-5 items-center justify-center rounded-full bg-foreground/80 text-background">
        <XIcon className="size-3" />
      </button>
    </div>
  );
}

/** Covers the page's main part while files are dragged over it. */
export function DropHint({ main }: { main: HTMLElement | null }) {
  if (!main) return null;
  return createPortal(
    <div
      aria-hidden
      style={{ left: main.offsetLeft, top: main.offsetTop, width: main.offsetWidth, height: main.offsetHeight }}
      className="pointer-events-none fixed z-40 flex animate-in items-center justify-center bg-background/92 p-3 duration-150 fade-in-0 motion-reduce:animate-none"
    >
      <div className="flex size-full flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed border-primary">
        <FilePlusIcon className="size-8 text-primary" strokeWidth={1.5} />
        <p className="text-[15px] font-medium">Drop files to add them to your message</p>
      </div>
    </div>,
    document.body,
  );
}
