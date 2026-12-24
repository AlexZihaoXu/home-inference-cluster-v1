// The composer: multi-line input with an expand button, "+" for files, the Effort picker and the
// send (or stop) button in the accent colour. Files and images can also be pasted or dropped, and a very long text that is
// pasted becomes a file.

import { FileChip } from "@/files/FileChip";
import { FileMenu } from "@/files/FileMenu";
import { api, type UploadView } from "@/lib/api";
import { useFileDrop } from "@/lib/file-drop";
import { dropDraft, keepDraft, keptDraft } from "@/lib/draft";
import { ImageError, prepareImage } from "@/lib/images";
import { sessionEnded } from "@/lib/session";
import { typeToFocus } from "@/lib/type-to-focus";
import { cn } from "@/lib/utils";
import { useApp } from "@/state";
import { ArrowUpIcon, FilePlusIcon, LoaderIcon, Maximize2Icon, Minimize2Icon, PlusIcon, SquareIcon, XIcon } from "lucide-react";
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { EffortPicker } from "./EffortPicker";
import { ImagePreview } from "./ImagePreview";

/** An image, or with `file` any other file. */
export interface PendingFile {
  key: string;
  id: string | null; // set once uploaded
  preview: string; // blob: URL of an image
  file?: { name: string; size: number; progress: number | null; upload?: UploadView; secret?: boolean };
  error?: string;
}

/** Files of one message, and the size of one: as the server takes them (UPLOAD_LIMITS in web/server/src/uploads/uploads.ts). */
const MAX_FILES = 20;
const MAX_BYTES = 30 * 1024 * 1024;
/** A pasted text from this length on is a file: it would only be in the way in the message box. */
const LONG_PASTE = 10_000;

/** Images that browsers show. A drawing (svg) is a text, for the model too; other formats are tried, HEIC can come without a type. */
const maybeImage = (f: File) => (f.type.startsWith("image/") && f.type !== "image/svg+xml") || (f.type === "" && /\.(heic|heif|avif|jxl)$/i.test(f.name));

export const Composer = memo(function Composer({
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
  const [text, setText] = useState(() => keptDraft()?.text ?? "");
  const [images, setImages] = useState<PendingFile[]>(() => keptDraft()?.images ?? []);
  const [expanded, setExpanded] = useState(false);
  const [multiline, setMultiline] = useState(false);
  const [sending, setSending] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const [preview, setPreview] = useState<number | null>(null);
  const wrapAt = useRef<number | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  /** Uploads on their way, to stop them; and the files, to try again. */
  const sent = useRef(new Map<string, { file: File; stop: AbortController }>());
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

  // Typing anywhere starts a message, also after a click elsewhere on the page.
  useEffect(() => typeToFocus(() => area.current), []);

  // A widget's suggestion for the next question: into the field, for the reader to send or change.
  useEffect(() => {
    const on = (e: Event) => {
      const draft = String((e as CustomEvent<unknown>).detail ?? "");
      setText((old) => (old.trim() ? old : draft));
      area.current?.focus();
    };
    window.addEventListener("composer-draft", on);
    return () => window.removeEventListener("composer-draft", on);
  }, []);

  // The session ended: what's here is kept for after signing in again.
  const typed = useRef({ text, images });
  typed.current = { text, images };
  useEffect(() => {
    dropDraft();
    return () => {
      if (sessionEnded()) keepDraft(typed.current);
      else {
        sent.current.forEach((x) => x.stop.abort());
        typed.current.images.forEach((i) => URL.revokeObjectURL(i.preview));
      }
    };
  }, []);

  const change = useCallback((key: string, to: Partial<PendingFile> | ((i: PendingFile) => Partial<PendingFile>)) =>
    setImages((list) => list.map((i) => (i.key === key ? { ...i, ...(typeof to === "function" ? to(i) : to) } : i))), []);

  const sendFile = useCallback((key: string, f: File) => {
    const stop = new AbortController();
    sent.current.set(key, { file: f, stop });
    const about = { name: f.name || "file", size: f.size };
    change(key, { error: undefined, preview: "", file: { ...about, progress: 0 } });
    const fail = (error: string) => change(key, { error, file: { ...about, progress: null } });
    if (f.size > MAX_BYTES) return fail(`Over ${MAX_BYTES / 1024 / 1024} MB, too large`);
    api.uploadFile(f, (progress) => change(key, (i) => (i.id || i.error ? {} : { file: { ...about, progress } })), stop.signal).then(
      (r) => change(key, { id: r.id, file: { name: r.name, size: r.size, progress: null, upload: r.upload, secret: r.secret } }),
      (err: Error) => fail(err.message),
    );
  }, [change]);

  const addFiles = useCallback(
    (files: File[]) => {
      const room = MAX_FILES - images.length;
      if (files.length > room) notify(`At most ${MAX_FILES} files per message.`);
      for (const f of files.slice(0, Math.max(0, room))) {
        const key = Math.random().toString(36).slice(2);
        setImages((list) => [...list, { key, id: null, preview: "", ...(maybeImage(f) ? {} : { file: { name: f.name, size: f.size, progress: 0 } }) }]);
        if (!maybeImage(f)) {
          sendFile(key, f);
          continue;
        }
        const drop = (message: string) => {
          notify(message);
          setImages((list) => {
            const gone = list.find((i) => i.key === key);
            if (gone?.preview) URL.revokeObjectURL(gone.preview);
            return list.filter((i) => i.key !== key);
          });
        };
        // prepareImage converts what the node can't take (WebP, AVIF, GIF, HEIC, …) to PNG or JPEG. What this browser can't
        // read as an image goes along as a file.
        prepareImage(f).then(
          (ready) => {
            const preview = URL.createObjectURL(ready);
            change(key, { preview });
            api.upload(ready).then(
              (r) => change(key, { id: r.id }),
              (err: Error) => drop(`Upload failed: ${err.message}`),
            );
          },
          (err: Error) => (err instanceof ImageError ? sendFile(key, f) : drop(`Couldn't prepare the image: ${err.message}`)),
        );
      }
    },
    [images.length, notify, change, sendFile],
  );

  const remove = (i: PendingFile) => {
    sent.current.get(i.key)?.stop.abort();
    sent.current.delete(i.key);
    if (i.id) void api.dropUpload(i.id).catch(() => {}); // else it goes by itself after an hour
    URL.revokeObjectURL(i.preview);
    setImages((list) => list.filter((x) => x.key !== i.key));
  };

  const canRetry = (i: PendingFile) => !!i.error && !!i.file && i.file.size <= MAX_BYTES;
  const again = (i: PendingFile) => {
    const s = sent.current.get(i.key);
    if (s) sendFile(i.key, s.file);
  };

  const dragged = useFileDrop(area, addFiles);

  const uploading = images.some((i) => i.id === null && !i.error);
  // What couldn't be sent is tried again or removed first: nobody should think that it went along.
  const failed = images.some((i) => i.error);
  const secret = images.filter((i) => i.file?.secret).map((i) => i.file!.name);
  const pictures = images.filter((i) => !i.file);
  const canSend = !running && !sending && !uploading && !failed && (text.trim().length > 0 || images.length > 0);

  const submit = async () => {
    if (!canSend) return;
    setSending(true);
    const ok = await onSend(text, images.map((i) => i.id!).filter(Boolean));
    setSending(false);
    if (ok) {
      images.forEach((i) => URL.revokeObjectURL(i.preview));
      sent.current.clear();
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
        "flex size-9 shrink-0 items-center justify-center rounded-full bg-primary text-primary-icon transition-opacity hover:opacity-90",
        !canSend && "bg-disabled text-disabled-foreground hover:opacity-100",
      )}
    >
      {sending || uploading ? <LoaderIcon className="size-4 animate-spin" /> : <ArrowUpIcon className="size-[18px]" strokeWidth={2.25} />}
    </button>
  );

  const plusButton = (
    <button
      type="button"
      onClick={() => fileInput.current?.click()}
      aria-label="Add files"
      className="flex size-9 shrink-0 items-center justify-center rounded-full text-foreground/80 hover:bg-muted"
    >
      <PlusIcon className="size-5" strokeWidth={1.75} />
    </button>
  );

  return (
    <div
      className={cn(
        "relative w-full rounded-[28px] border bg-card shadow-[0_2px_12px_rgba(0,0,0,0.05)] transition-colors",
        dragged && "border-primary",
        className,
      )}
    >
      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          addFiles(Array.from(e.target.files ?? []));
          e.target.value = "";
        }}
      />
      {dragged && <DropHint main={area.current?.closest("main") ?? null} />}
      {images.length > 0 && (
        <div className="flex flex-wrap gap-2 px-3 pt-3">
          <ImagePreview images={pictures.map((i) => ({ src: i.preview, alt: "Image to send" }))} at={preview} onAt={setPreview} />
          {images.map((img) => img.file ? (
            <FileMenu key={img.key} about={{ kind: "waiting", failed: canRetry(img) }} onRetry={() => again(img)} onRemove={() => remove(img)}><FileChip
              path={img.file.name} size={img.file.size} upload={img.file.upload} progress={img.file.progress} error={img.error}
              onOpen={canRetry(img) ? () => again(img) : undefined}
              onRemove={() => remove(img)}
            /></FileMenu>
          ) : (
            <FileMenu key={img.key} about={{ kind: "waiting", failed: false }} onRemove={() => remove(img)}><div className="has-menu relative size-16 overflow-hidden rounded-xl border bg-muted data-[state=open]:ring-[3px] data-[state=open]:ring-ring/50">
              {img.preview ? (
                <button type="button" aria-label="Show the image large" onClick={() => setPreview(pictures.indexOf(img))} className="block size-full outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
                  <img src={img.preview} alt="" className={cn("size-full object-cover", !img.id && "opacity-50")} />
                </button>
              ) : (
                <div className="size-full animate-pulse bg-muted" aria-label="Preparing image" />
              )}
              {!img.id && <LoaderIcon className="absolute inset-0 m-auto size-4 animate-spin" />}
              <button
                type="button"
                aria-label="Remove image"
                onClick={() => remove(img)}
                className="absolute top-1 right-1 flex size-5 items-center justify-center rounded-full bg-foreground/80 text-background"
              >
                <XIcon className="size-3" />
              </button>
            </div></FileMenu>
          ))}
        </div>
      )}
      {secret.length > 0 && (
        <p className="px-4 pt-2 text-[13px] leading-[18px] text-muted-foreground">
          {secret.length === 1 ? `${secret[0]} looks` : `${secret.join(" and ")} look`} as if there are passwords or keys inside. The model will read them.
        </p>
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
                return;
              }
              const pasted = e.clipboardData.getData("text/plain");
              if (pasted.length >= LONG_PASTE && images.length < MAX_FILES) {
                e.preventDefault();
                addFiles([new File([pasted], "Pasted text.txt", { type: "text/plain" })]);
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
});

/** Covers the chat area while files are dragged over it. */
function DropHint({ main }: { main: HTMLElement | null }) {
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
