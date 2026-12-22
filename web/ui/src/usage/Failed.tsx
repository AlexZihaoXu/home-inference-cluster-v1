import { Button } from "@/components/ui/button";
import { PILL } from "@/settings/Row";

export function Failed({ children, retry }: { children: string; retry: () => void }) {
  return (
    <div role="alert" className="mb-5 flex items-center justify-between gap-4 border-y py-3 text-[13px] leading-[18px] text-destructive">
      <span>Couldn&apos;t load this: {children}</span>
      <Button variant="outline" className={`${PILL} text-foreground`} onClick={retry}>
        Try again
      </Button>
    </div>
  );
}
