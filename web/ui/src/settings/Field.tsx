// The fields of a form that is saved as a whole, with the error at the one it's about, and the bar that saves it (Electricity.tsx, also of
// a node).

import { DayPicker } from "@/components/DayPicker";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import "@/nodes/nodes.css";
import { createContext, useContext, type ReactNode } from "react";

/** What is wrong, by the field it's about ("" is about everything). */
export type Wrong = { field: string; text: string } | null;
export const WrongContext = createContext<{ wrong: Wrong; id: string }>({ wrong: null, id: "" });

export const Value = ({ children }: { children: ReactNode }) => <span className="shrink-0 text-sm font-medium tabular-nums">{children}</span>;

/** The error of a field, if it has one, on a line of its own. */
export function At({ field }: { field: string }) {
  const { wrong, id } = useContext(WrongContext);
  return wrong?.field === field ? <span id={id} role="alert" className="block text-13 leading-l18 text-destructive">{wrong.text}</span> : null;
}

export function Field({ field, value, onChange, unit, type, label, labelledBy, className, disabled }: {
  field: string; value: string; onChange: (v: string) => void; unit?: string; type?: "time"; label?: string; labelledBy?: string; className?: string; disabled?: boolean;
}) {
  const { wrong, id } = useContext(WrongContext);
  const isWrong = wrong?.field === field;
  return (
    <label className={cn("set-field", className)} data-wrong={isWrong}>
      <input
        value={value}
        type={type ?? "text"}
        step={type === "time" ? 900 : undefined}
        inputMode={unit ? "decimal" : undefined}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        disabled={disabled}
        data-field={field}
        aria-label={label}
        aria-labelledby={labelledBy}
        aria-invalid={isWrong}
        aria-describedby={isWrong ? id : undefined}
        onChange={(e) => onChange(e.target.value)}
      />
      {unit && <span>{unit}</span>}
    </label>
  );
}

/** The same for a day. */
export function DayField({ field, ...p }: { field: string; value: string; onChange: (v: string) => void; labelledBy: string; align?: "start" | "end"; className?: string }) {
  const { wrong, id } = useContext(WrongContext);
  const isWrong = wrong?.field === field;
  return <DayPicker {...p} field={field} wrong={isWrong} describedBy={isWrong ? id : undefined} />;
}

/** Below a form with changes. */
export function SaveBar({ open, busy, onUndo }: { open: boolean; busy: boolean; onUndo: () => void }) {
  return (
    <div className="node-save" data-open={open} inert={!open} role="region" aria-label="Unsaved changes">
      <div>
        <span className="truncate">Not saved yet</span>
        <div className="flex shrink-0 gap-2">
          <Button type="button" variant="ghost" className="h-8 rounded-full px-3 text-muted-foreground" onClick={onUndo}>Undo</Button>
          <Button type="submit" className="h-8 rounded-full px-3.5" disabled={busy}>Save</Button>
        </div>
      </div>
    </div>
  );
}
