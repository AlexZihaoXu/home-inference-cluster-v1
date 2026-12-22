// Someone's API keys, for an admin (settings/People.tsx): which there are, and switching one off and on again. Not the keys
// themselves: the server doesn't have them either.

import { FormError } from "@/components/fields";
import { ScrollFade } from "@/components/ScrollFade";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, type ApiKey, type Person } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Switch } from "radix-ui";
import { useState } from "react";
import { lastUsed, ending } from "./key-text";
import "./keys.css";
import { useLast } from "./parts";

export interface KeysOf { person: Person; keys: ApiKey[] }

/** `of`: loaded already, so that the window opens at its full size. */
export function PersonKeys({ of, onChange, onClose }: { of: KeysOf | null; onChange: (k: KeysOf) => void; onClose: () => void }) {
  const it = useLast(of);
  const [error, setError] = useState<string>();
  const turn = async (k: ApiKey, on: boolean) => {
    if (!of) return;
    setError(undefined);
    const put = (x: ApiKey) => onChange({ ...of, keys: of.keys.map((y) => (y.id === x.id ? x : y)) });
    put({ ...k, off: !on });
    try {
      put((await api.switchKey(of.person.id, k.id, !on)).key);
    } catch (err) {
      put(k);
      setError((err as Error).message);
    }
  };
  return (
    <Dialog open={!!of} onOpenChange={(o) => !o && (setError(undefined), onClose())}>
      <DialogContent className="rounded-2xl sm:max-w-md" onOpenAutoFocus={(e) => (e.preventDefault(), (e.currentTarget as HTMLElement).focus())}>
        <DialogHeader>
          <DialogTitle className="pr-6 text-left leading-snug [overflow-wrap:anywhere]">API keys of {it?.person.name}</DialogTitle>
          <DialogDescription className="text-left">
            {it?.keys.length ? "A key that is switched off stops working right away. They see that an admin did it, and can still make another one." : "They haven't made any."}
          </DialogDescription>
        </DialogHeader>
        {error && <FormError>{error}</FormError>}
        {!!it?.keys.length && (
          <ScrollFade from="from-dialog" className="-my-2 max-h-[min(360px,50dvh)]">
            <ul>
              {it.keys.map((k) => (
                <li key={k.id} className="key-row">
                  <div className="min-w-0">
                    <div id={`key-${k.id}`} className={cn("truncate text-sm leading-5 font-medium", k.off && "text-muted-foreground")} title={k.name}>{k.name}</div>
                    <div className="mt-0.5 text-[13px] leading-[18px] text-muted-foreground">{ending(k)}, {lastUsed(k)}</div>
                  </div>
                  <Switch.Root checked={!k.off} onCheckedChange={(on) => void turn(k, on)} aria-labelledby={`key-${k.id}`} className="wg-switch mr-[3px]">
                    <Switch.Thumb className="wg-switch-thumb" />
                  </Switch.Root>
                </li>
              ))}
            </ul>
          </ScrollFade>
        )}
      </DialogContent>
    </Dialog>
  );
}
