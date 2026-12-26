// The search of what is open on a phone: a round button beside the tabs at the bottom, where a thumb is (panel-host.tsx). Touched, it opens into a field there, above the keyboard.

import { SearchIcon, XIcon } from "lucide-react";
import { useRef } from "react";
import { createPortal, flushSync } from "react-dom";
import { useBackCloses, useBeforeEscape, useFoot } from "../panel-host";

/** Above all pages that lie over one another. */
const LEVEL = 100;
/** `query`: null while it's closed. `onEnter`: what the keyboard's button does. */
export function Find({ label, query, onQuery, onEnter }: { label: string; query: string | null; onQuery: (q: string | null) => void; onEnter?: () => void }) {
  const foot = useFoot();
  const field = useRef<HTMLInputElement>(null);
  const open = query !== null;
  const close = () => {
    field.current?.blur();
    onQuery(null);
  };
  useBackCloses(open, close, LEVEL);
  useBeforeEscape(open, () => (close(), true));
  if (!foot) return null;
  return createPortal(
    <div className="find" data-open={open || undefined} role="search">
      <div className="find-field">
        <SearchIcon aria-hidden />
        <input
          ref={field} value={query ?? ""} disabled={!open} type="text" inputMode="search" maxLength={200} placeholder={label} aria-label={label} autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} enterKeyHint="search"
          onChange={(e) => onQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
            // The keyboard makes room for what was found.
            e.currentTarget.blur();
            onEnter?.();
          }}
        />
        {query && <button type="button" className="find-clear" aria-label="Clear" onClick={() => { onQuery(""); field.current?.focus({ preventScroll: true }); }}><XIcon aria-hidden /></button>}
        {!open && (
          <button type="button" className="find-open" aria-label={label} onClick={() => {
            // An iPhone shows its keyboard only for what gets the focus right now.
            flushSync(() => onQuery(""));
            field.current?.focus({ preventScroll: true });
          }} />
        )}
      </div>
      <button type="button" className="find-close" aria-label="Close the search" inert={!open} onClick={close}><XIcon aria-hidden /></button>
    </div>,
    foot,
  );
}
