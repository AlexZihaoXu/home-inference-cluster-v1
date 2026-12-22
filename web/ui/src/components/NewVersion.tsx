// "A new version is ready": a small notice at the top right of an open tab after an update.

import { Button } from "@/components/ui/button";
import { useNewVersion } from "@/lib/new-version";
import { XIcon } from "lucide-react";
import { useState } from "react";

export function NewVersion() {
  const newer = useNewVersion();
  const [hidden, setHidden] = useState(false);
  if (!newer || hidden) return null;
  return (
    <div
      role="status"
      className="fixed top-3 right-3 z-40 flex animate-in items-center gap-2 rounded-full border bg-popover py-1.5 pr-1.5 pl-4 text-popover-foreground shadow-lg duration-200 fade-in-0 slide-in-from-top-2 motion-reduce:animate-none"
    >
      <span>A new version is ready</span>
      <Button size="sm" className="rounded-full" onClick={() => window.location.reload()}>
        Refresh
      </Button>
      <Button variant="ghost" size="icon-sm" className="size-7 rounded-full text-muted-foreground" aria-label="Not now" onClick={() => setHidden(true)}>
        <XIcon className="size-4" />
      </Button>
    </div>
  );
}
