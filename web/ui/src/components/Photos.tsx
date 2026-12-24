// The pictures of one <photos> tag (INF-5): one, or a row of two to four. Our server looks for them while the answer is
// written and serves them itself; the browser never contacts the sites they're from.
//
// The space is fixed from the start: the height comes from the number asked for, and only the widths follow the
// pictures. When none can be shown it folds away.

import { FileMenu } from "@/files/FileMenu";
import type { Photo, PhotoSet, PhotoTag } from "@/lib/photos";
import { api } from "@/lib/api";
import { siteName } from "@/lib/sites";
import { ImageOffIcon } from "lucide-react";
import { type CSSProperties, createContext, useContext, useEffect, useRef, useState } from "react";
import { ImagePreview } from "./ImagePreview";
import { openLinkDialog } from "./LinkDialog";
import "./photos.css";

export interface PhotoSource {
  chatId: string;
  messageId: string;
  /** What's stored with the message. */
  saved: PhotoSet[];
  /** Hands on what came in later, for copying. */
  found: (set: PhotoSet) => void;
}
export const PhotosContext = createContext<PhotoSource | null>(null);

/** `alone`: the answer has nothing else to show. */
export function Photos({ tag, alone }: { tag: PhotoTag; alone: boolean }) {
  const from = useContext(PhotosContext);
  const saved = from?.saved.find((s) => s.query === tag.query)?.items;
  const [got, setGot] = useState<Photo[] | null>(null);
  const items = saved ?? got ?? (from ? null : []);
  const waiting = items === null;
  const { chatId, messageId, found } = from ?? {};
  useEffect(() => {
    if (!waiting || !chatId || !messageId) return;
    let on = true;
    api.photos(chatId, messageId, tag.query).then(
      (r) => {
        if (!on) return;
        setGot(r.items);
        found?.({ query: tag.query, items: r.items });
      },
      () => on && setGot([]),
    );
    return () => {
      on = false;
    };
  }, [waiting, chatId, messageId, tag.query, found]);

  const [preview, setPreview] = useState<number | null>(null);
  const none = items?.length === 0;
  return (
    <>
      <div className="photos" data-none={none || undefined} aria-busy={waiting}>
        <div className="photos-fold">
          <div className="photos-row" data-count={tag.count}>
            {items === null
              ? Array.from({ length: tag.count }, (_, i) => <div key={i} className="photo" data-waiting=""><div className="photo-frame" /><div className="photo-line" /></div>)
              : items.map((p, i) => <Picture key={i} photo={p} onOpen={() => setPreview(i)} />)}
          </div>
        </div>
        {waiting && <span className="sr-only">Looking for pictures</span>}
        {!!items?.length && <ImagePreview images={items.map((p) => ({ src: p.src, alt: p.title }))} at={preview} onAt={setPreview} />}
      </div>
      {none && alone && <p className="photos-none">No pictures found.</p>}
    </>
  );
}

function Picture({ photo, onOpen }: { photo: Photo; onOpen: () => void }) {
  const [state, setState] = useState<"loading" | "loaded" | "failed">("loading");
  const img = useRef<HTMLImageElement>(null);
  // Loaded before React listened.
  useEffect(() => {
    if (img.current?.complete && img.current.naturalWidth) setState("loaded");
  }, []);
  const ratio = Math.min(1.9, Math.max(0.75, photo.width / photo.height));
  return (
    <figure className="photo" style={{ "--ratio": ratio } as CSSProperties}>
      <FileMenu about={state === "loaded" ? { kind: "picture", src: photo.src } : null} open={false} onOpen={onOpen}>
      <button type="button" className="photo-frame has-menu" disabled={state !== "loaded"} aria-label={`Show large: ${photo.title}`} onClick={onOpen}>
        {state === "failed" ? (
          <ImageOffIcon aria-hidden />
        ) : (
          <img ref={img} src={photo.src} alt="" data-loaded={state === "loaded" || undefined} loading="lazy" decoding="async" draggable={false} onLoad={() => setState("loaded")} onError={() => setState("failed")} />
        )}
      </button>
      </FileMenu>
      <figcaption>
        <span className="photo-title" title={photo.title}>{photo.title}</span>
        <a
          href={photo.page}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => {
            e.preventDefault();
            openLinkDialog(photo.page);
          }}
        >
          {siteName(photo.page, { title: photo.title })}
        </a>
      </figcaption>
    </figure>
  );
}
