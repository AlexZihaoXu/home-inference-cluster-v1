// Pictures of the conversation: in a message one is shown large and several as a grid of tiles, under a step they are small. They come from pi once they're in sight.

import { ImagePreview } from "@/components/ImagePreview";
import { FileMenu } from "@/files/FileMenu";
import { whenNear } from "@/lib/fill";
import { IN_CHAT, sharpen } from "@/lib/tiny";
import { cn } from "@/lib/utils";
import { ImageOffIcon } from "lucide-react";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { hold, seen } from "./seen";

/** The session, if pi can be asked for pictures. */
export const PicturesContext = createContext<string | null>(null);

export interface Place { item: string; n: number }
export const placesOf = (items: ReadonlyArray<{ id: string; images?: number }>): Place[] => items.flatMap((i) => Array.from({ length: Math.min(i.images ?? 0, 50) }, (_, n) => ({ item: i.id, n })));
const keyOf = (p: Place) => `${p.item} ${p.n}`;

export function Pictures({ places, small, className }: { places: readonly Place[]; small?: boolean; className?: string }) {
  const session = useContext(PicturesContext);
  const [there, setThere] = useState<Readonly<Record<string, string>>>({});
  const [at, setAt] = useState<number | null>(null);
  if (!session || !places.length) return null;
  const loaded = places.filter((p) => there[keyOf(p)]);
  const one = places.length === 1;
  return (
    <div className={cn(small ? "remote-pictures-small" : "remote-pictures", className)} data-one={(!small && one) || undefined}>
      {places.map((p) => (
        <Tile key={keyOf(p)} session={session} place={p} src={there[keyOf(p)]} whole={small || one} most={small ? 96 : one ? IN_CHAT : null} onSrc={(src) => setThere((t) => ({ ...t, [keyOf(p)]: src }))} onOpen={() => setAt(loaded.indexOf(p))} />
      ))}
      <ImagePreview images={loaded.map((p) => ({ src: there[keyOf(p)]!, alt: "Picture", save: there[keyOf(p)]! }))} at={at} onAt={setAt} />
    </div>
  );
}

function Tile({ session, place, src, whole, most, onSrc, onOpen }: { session: string; place: Place; src: string | undefined; /** Not cut to a square. */ whole: boolean; /** So large is a very small one; null: as large as its square. */ most: number | null; onSrc: (src: string) => void; onOpen: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const { item, n } = place;
  const has = src !== undefined;
  const told = useRef(onSrc);
  told.current = onSrc;
  useEffect(() => hold(session, item, n), [session, item, n]);
  useEffect(() => {
    const el = box.current;
    if (!el || has) return;
    let over = false;
    const leave = whenNear(el, () => void seen(session, item, n).then((url) => !over && told.current(url), () => !over && setFailed(true)), 300);
    return () => {
      over = true;
      leave();
    };
  }, [session, item, n, has]);
  if (!src) return (
    <div ref={box} className="remote-picture-wait" title={failed ? "This picture can't be loaded" : undefined}>
      {failed && <ImageOffIcon className="size-5" aria-label="This picture can't be loaded" />}
    </div>
  );
  return (
    <FileMenu about={{ kind: "picture", src, save: src }} open={false} onOpen={onOpen}>
      <button type="button" aria-label="Show the picture large" onClick={onOpen} className="has-menu remote-in">
        <img src={src} alt="Picture" onLoad={(e) => sharpen(e.currentTarget, most)} className={whole ? undefined : "size-full object-cover"} />
      </button>
    </FileMenu>
  );
}
