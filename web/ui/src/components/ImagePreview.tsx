// A click on an attached image shows it large over the page (it used to open in a new tab). Click the image to
// see it at full size when it's larger than the window (then scroll around); click beside it, press Escape or
// use the X to close. Several images: arrows and arrow keys.

import { FileMenu } from "@/files/FileMenu";
import { sharpenLarge } from "@/lib/tiny";
import { cn } from "@/lib/utils";
import { ChevronLeftIcon, ChevronRightIcon, DownloadIcon, XIcon } from "lucide-react";
import { Dialog } from "radix-ui";
import { useEffect, useRef, useState } from "react";

export interface PreviewItem {
  src: string;
  alt: string;
  /** Where to download it, if that's offered. */
  save?: string;
}

const ROUND = "flex size-10 items-center justify-center rounded-full bg-black/50 text-white outline-none transition-colors hover:bg-black/70 focus-visible:ring-2 focus-visible:ring-white/80";

/** `at`: the image shown, or null when closed. */
export function ImagePreview({ images, at, onAt }: { images: PreviewItem[]; at: number | null; onAt: (at: number | null) => void }) {
  // The last image stays while the preview fades out.
  const [shown, setShown] = useState(at ?? 0);
  if (at !== null && at !== shown) setShown(at);
  const [full, setFull] = useState(false);
  const [larger, setLarger] = useState(false);
  /** What was clicked: the focus goes back there. */
  const opener = useRef<HTMLElement | null>(null);
  const img = useRef<HTMLImageElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  /** Where the image was clicked (0..1), to keep that spot in view at full size. */
  const spot = useRef({ x: 0.5, y: 0.5 });
  useEffect(() => setFull(false), [at]);

  const measure = () => {
    const el = img.current, room = scroller.current;
    if (el && room && !full) {
      const { paddingLeft, paddingTop } = getComputedStyle(room);
      sharpenLarge(el, room.clientWidth - 2 * parseFloat(paddingLeft), room.clientHeight - 2 * parseFloat(paddingTop));
    }
    if (el && !full) setLarger(el.naturalWidth > el.clientWidth + 1 || el.naturalHeight > el.clientHeight + 1);
  };
  useEffect(() => {
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  });
  useEffect(() => {
    const el = scroller.current;
    if (!el || !full) return;
    el.scrollTo(el.scrollWidth * spot.current.x - el.clientWidth / 2, el.scrollHeight * spot.current.y - el.clientHeight / 2);
  }, [full]);

  const item = images[shown];
  const many = images.length > 1;
  const go = (d: number) => onAt((shown + d + images.length) % images.length);

  return (
    <Dialog.Root open={at !== null} onOpenChange={(o) => !o && onAt(null)}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/85 duration-200 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0 motion-reduce:animate-none" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed inset-0 z-50 outline-none duration-200 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 motion-reduce:animate-none"
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
            (e.currentTarget as HTMLElement).focus();
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            opener.current?.focus({ preventScroll: true });
          }}
          onKeyDown={(e) => {
            if (!many || full) return;
            if (e.key === "ArrowLeft") go(-1);
            if (e.key === "ArrowRight") go(1);
          }}
        >
          <Dialog.Title className="sr-only">Image preview</Dialog.Title>
          <div
            ref={scroller}
            data-preview-area=""
            className={cn("flex size-full", full ? "overflow-auto overscroll-contain" : "items-center justify-center p-4 sm:px-16 sm:py-10")}
            onClick={(e) => e.target === e.currentTarget && onAt(null)}
          >
            {item && (
              <FileMenu about={{ kind: "picture", src: item.src, save: item.save }} open onOpen={() => onAt(null)}>
              <img
                ref={img}
                src={item.src}
                alt={item.alt}
                onLoad={measure}
                onClick={(e) => {
                  if (!full && !larger) return;
                  const r = e.currentTarget.getBoundingClientRect();
                  spot.current = { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
                  setFull(!full);
                }}
                // m-auto centres it at full size too, and still lets every edge be reached by scrolling.
                className={cn("m-auto", full ? "max-w-none shrink-0 cursor-zoom-out" : "max-h-full max-w-full rounded-lg object-contain", !full && larger && "cursor-zoom-in")}
              />
              </FileMenu>
            )}
          </div>
          {item?.save && (
            <a href={item.save} download className={cn(ROUND, "absolute top-3 right-15")} aria-label="Download" title="Download">
              <DownloadIcon className="size-5" />
            </a>
          )}
          <Dialog.Close className={cn(ROUND, "absolute top-3 right-3")} aria-label="Close">
            <XIcon className="size-5" />
          </Dialog.Close>
          {many && !full && (
            <>
              <button type="button" className={cn(ROUND, "absolute top-1/2 left-3 -translate-y-1/2")} aria-label="Previous image" onClick={() => go(-1)}>
                <ChevronLeftIcon className="size-5" />
              </button>
              <button type="button" className={cn(ROUND, "absolute top-1/2 right-3 -translate-y-1/2")} aria-label="Next image" onClick={() => go(1)}>
                <ChevronRightIcon className="size-5" />
              </button>
              <p className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-black/50 px-3 py-1 text-[13px] text-white tabular-nums">
                {shown + 1} / {images.length}
              </p>
            </>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
