// The composer: multi-line input with an expand button, "+" for images, the Effort picker and the
// send (or stop) button in the accent colour. Images can also be pasted or dropped.

import { api } from "@/lib/api";
import { ImageError, prepareImage } from "@/lib/images";
import { cn } from "@/lib/utils";
import { useApp } from "@/state";
import { ArrowUpIcon, LoaderIcon, Maximize2Icon, Minimize2Icon, PlusIcon, SquareIcon, XIcon } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { EffortPicker } from "./EffortPicker";

export interface PendingImage {
  key: string;
  id: string | null; // set once uploaded
  preview: string; // blob: URL
  error?: string;
}

// Any image: formats the node can't take are converted to PNG or JPEG before upload (lib/images.ts).
const ACCEPT = "image/*";
const MAX_IMAGES = 10;

export function Composer({
  onSend, onStop, running, autoFocus, className, placeholder = "Ask anything",
}: {
  onSend: (text: string, attachmentIds: string[]) => Promise<boolean>;
  onStop?: () => void;
  running?: boolean;
  autoFocus?: boolean;
  className?: string;
  placeholder?: string;
}) {
  const { notify } = useApp();
  const [text, setText] = useState("");
  const [images, setImages] = useState<PendingImage[]>([]);
  const [expanded, setExpanded] = useState(false);
  const [multiline, setMultiline] = useState(false);
  const [sending, setSending] = useState(false);
  const [dragging, setDragging] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const wrapAt = useRef<number | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const touch = typeof window !== "undefined" && window.matchMedia("(hover: none)").matches;

  // Grow with the text (up to a limit); switch to the two-row layout once there is more than one line.
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "auto";
    const max = expanded ? window.innerHeight * 0.6 : 240;
    el.style.height = `${Math.min(el.scrollHeight, max)}px`;
    const lineHeight = parseFloat(getComputedStyle(el).lineHeight) || 24;
    const wraps = el.scrollHeight > lineHeight * 1.6 + 8;
    // Hysteresis: the two-row layout gives the text more width, so don't flip back right away.
    if (wraps && wrapAt.current === null) wrapAt.current = text.length;
    if (!wraps && wrapAt.current !== null && text.length < wrapAt.current * 0.9) wrapAt.current = null;
    setMultiline(expanded || text.includes("\n") || wrapAt.current !== null);
  }, [text, expanded, multiline]);

  useEffect(() => {
    if (autoFocus && !touch) area.current?.focus();
  }, [autoFocus, touch]);

  useEffect(() => () => images.forEach((i) => URL.revokeObjectURL(i.preview)), []); // eslint-disable-line react-hooks/exhaustive-deps

  const addFiles = useCallback(
    (files: File[]) => {
      // Anything image-like goes on; HEIC can arrive with an empty type. prepareImage converts what the
      // node can't take (WebP, AVIF, GIF, HEIC, …) to PNG or JPEG and rejects what the browser can't decode.
      const imgs = files.filter((f) => f.type.startsWith("image/") || f.type === "");
      if (imgs.length < files.length) notify("Only images can be attached.");
      const room = MAX_IMAGES - images.length;
      if (imgs.length > room) notify(`At most ${MAX_IMAGES} images per message.`);
      for (const f of imgs.slice(0, Math.max(0, room))) {
        const key = Math.random().toString(36).slice(2);
        setImages((list) => [...list, { key, id: null, preview: "" }]);
        const drop = (message: string) => {
          notify(message);
          setImages((list) => {
            const gone = list.find((i) => i.key === key);
            if (gone?.preview) URL.revokeObjectURL(gone.preview);
            return list.filter((i) => i.key !== key);
          });
        };
        prepareImage(f).then(
          (ready) => {
            const preview = URL.createObjectURL(ready);
            setImages((list) => list.map((i) => (i.key === key ? { ...i, preview } : i)));
            api.upload(ready).then(
              (r) => setImages((list) => list.map((i) => (i.key === key ? { ...i, id: r.id } : i))),
              (err: Error) => drop(`Upload failed: ${err.message}`),
            );
          },
          (err: Error) => drop(err instanceof ImageError ? err.message : `Couldn't prepare the image: ${err.message}`),
        );
      }
    },
    [images.length, notify],
  );

  const uploading = images.some((i) => i.id === null);
  const canSend = !running && !sending && !uploading && (text.trim().length > 0 || images.length > 0);

  const submit = async () => {
    if (!canSend) return;
    setSending(true);
    const ok = await onSend(text, images.map((i) => i.id!).filter(Boolean));
    setSending(false);
    if (ok) {
      images.forEach((i) => URL.revokeObjectURL(i.preview));
      setText("");
      setImages([]);
      setExpanded(false);
      if (!touch) area.current?.focus();
    }
  };

  const sendButton = running ? (
    <button
      type="button"
      onClick={onStop}
      aria-label="Stop"
      className="flex size-9 shrink-0 items-center justify-center rounded-full bg-foreground text-background transition-opacity hover:opacity-85"
    >
      <SquareIcon className="size-3.5 fill-current" />
    </button>
  ) : (
    <button
      type="button"
      onClick={() => void submit()}
      disabled={!canSend}
      aria-label="Send"
      className={cn(
        "flex size-9 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground transition-opacity hover:opacity-90",
        !canSend && "bg-[#8f8d87] hover:opacity-100", // grey, 3.3:1 against the composer and for the icon
      )}
    >
      {sending || uploading ? <LoaderIcon className="size-4 animate-spin" /> : <ArrowUpIcon className="size-[18px]" strokeWidth={2.25} />}
    </button>
  );

  const plusButton = (
    <button
      type="button"
      onClick={() => fileInput.current?.click()}
      aria-label="Add images"
      className="flex size-9 shrink-0 items-center justify-center rounded-full text-foreground/80 hover:bg-muted"
    >
      <PlusIcon className="size-5" strokeWidth={1.75} />
    </button>
  );

  return (
    <div
      className={cn(
        "relative w-full rounded-[28px] border bg-card shadow-[0_2px_12px_rgba(0,0,0,0.05)] transition-colors",
        dragging && "border-primary",
        className,
      )}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        addFiles(Array.from(e.dataTransfer.files));
      }}
    >
      <input
        ref={fileInput}
        type="file"
        accept={ACCEPT}
        multiple
        hidden
        onChange={(e) => {
          addFiles(Array.from(e.target.files ?? []));
          e.target.value = "";
        }}
      />
      {images.length > 0 && (
        <div className="flex flex-wrap gap-2 px-3 pt-3">
          {images.map((img) => (
            <div key={img.key} className="relative size-16 overflow-hidden rounded-xl border bg-muted">
              {img.preview ? (
                <img src={img.preview} alt="" className={cn("size-full object-cover", !img.id && "opacity-50")} />
              ) : (
                <div className="size-full animate-pulse bg-muted" aria-label="Preparing image" />
              )}
              {!img.id && <LoaderIcon className="absolute inset-0 m-auto size-4 animate-spin" />}
              <button
                type="button"
                aria-label="Remove image"
                onClick={() => {
                  URL.revokeObjectURL(img.preview);
                  setImages((list) => list.filter((i) => i.key !== img.key));
                }}
                className="absolute top-1 right-1 flex size-5 items-center justify-center rounded-full bg-foreground/80 text-background"
              >
                <XIcon className="size-3" />
              </button>
            </div>
          ))}
        </div>
      )}
      <div className={cn("flex items-center gap-1 p-2", multiline && "flex-col items-stretch gap-0")}>
        {!multiline && plusButton}
        <div className={cn("relative flex min-w-0 flex-1", multiline && "px-2 pt-1")}>
          {/* One line is as tall as the buttons (py-1.5 + leading-6 = h-9 in rem), so the row stays centred. */}
          <textarea
            ref={area}
            value={text}
            rows={1}
            placeholder={placeholder}
            aria-label="Message"
            onChange={(e) => setText(e.target.value)}
            onPaste={(e) => {
              const files = Array.from(e.clipboardData.files);
              if (files.length) {
                e.preventDefault();
                addFiles(files);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !touch && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void submit();
              }
            }}
            className={cn(
              "thin-scroll block max-h-[60vh] min-h-9 w-full resize-none bg-transparent px-1.5 py-1.5 text-[15px] leading-6 outline-none placeholder:text-muted-foreground",
              multiline && "pr-9",
              expanded && "min-h-[40vh]",
            )}
          />
          {multiline && (
            <button
              type="button"
              aria-label={expanded ? "Collapse" : "Expand"}
              onClick={() => setExpanded((v) => !v)}
              className="absolute top-1.5 right-0 flex size-7 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              {expanded ? <Minimize2Icon className="size-4" /> : <Maximize2Icon className="size-4" />}
            </button>
          )}
        </div>
        {multiline ? (
          <div className="flex items-center gap-1 pt-1">
            {plusButton}
            <div className="flex-1" />
            <EffortPicker />
            {sendButton}
          </div>
        ) : (
          <>
            <EffortPicker />
            {sendButton}
          </>
        )}
      </div>
    </div>
  );
}
