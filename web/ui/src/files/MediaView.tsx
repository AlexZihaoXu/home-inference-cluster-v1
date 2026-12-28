// A video or a sound of a file panel. The player (Video.js 10) is only loaded once there is something to play.

import { Button } from "@/components/ui/button";
import { DownloadIcon } from "lucide-react";
import { lazy, Suspense, useEffect, useState } from "react";
import type { Media } from "./model";

const Player = lazy(() => import("./Player"));
const Waits = () => <div className="file-wait"><span className="pending-dot" role="status" aria-label="Loading" /></div>;

/** Nothing to see of a file, but it can be saved. */
export function NoPreview({ children, onSave, onAgain }: { children: string; onSave?: (() => void) | null; onAgain?: () => void }) {
  return (
    <div className="file-note text-muted-foreground">
      <p className="max-w-sm text-pretty">{children}</p>
      {(onSave || onAgain) && (
        <div className="flex gap-2 text-foreground">
          {onSave && <Button variant="outline" className="h-9 gap-2 rounded-full px-4" onClick={onSave}><DownloadIcon className="size-4" aria-hidden />Download</Button>}
          {onAgain && <Button variant="ghost" className="h-9 rounded-full px-4" onClick={onAgain}>Try again</Button>}
        </div>
      )}
    </div>
  );
}

export function MediaView({ src, name, media, onSave }: { src: string; name: string; media: Media; onSave: (() => void) | null }) {
  const [failed, setFailed] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  useEffect(() => setFailed(null), [src]);
  if (failed === src) return <NoPreview onSave={onSave} onAgain={() => { setTries((n) => n + 1); setFailed(null); }}>{`This ${media === "video" ? "video" : "sound"} couldn't be played. Your browser may not know its format.`}</NoPreview>;
  return <Suspense fallback={<Waits />}><Player key={`${src} ${tries}`} src={src} name={name} media={media} onFailed={() => setFailed(src)} /></Suspense>;
}
