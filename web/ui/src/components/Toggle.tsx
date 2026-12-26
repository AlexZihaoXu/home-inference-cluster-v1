import { Switch } from "radix-ui";

export function Toggle({ on, onChange, labelledBy, disabled }: { on: boolean; onChange: (on: boolean) => void; labelledBy: string; disabled?: boolean }) {
  return (
    <Switch.Root checked={on} onCheckedChange={onChange} disabled={disabled} aria-labelledby={labelledBy} className="wg-switch disabled:opacity-50">
      <Switch.Thumb className="wg-switch-thumb" />
    </Switch.Root>
  );
}
