// What to do so that a session shows up here.

import { Face } from "@/components/Face";
import { cn } from "@/lib/utils";
import { useLink } from "@/settings/parts";

export function HowToBegin({ className }: { className?: string }) {
  const keys = useLink("/settings/keys");
  return (
    <div className={cn("flex flex-col items-center text-center", className)}>
      <Face mood="awake" className="mb-5 size-[72px]" />
      <h1 className="font-serif text-[1.75rem] leading-tight text-balance">Follow pi from here</h1>
      <p className="mt-2 max-w-[29rem] text-[15px] leading-6 text-pretty text-muted-foreground">
        A session of pi on your computer, live on any device where you're signed in. You can answer it, too.
      </p>
      <ol className="remote-steps mt-7 max-w-[29rem] text-left text-[15px] leading-6">
        <li className="text-pretty">
          Set up pi with the command in <a {...keys} className="rounded-sm whitespace-nowrap text-link underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50">Settings &gt; API keys</a>.
        </li>
        <li className="text-pretty">
          Type <code className="remote-code">/remote-control</code> in pi. The session shows up here.
        </li>
      </ol>
      <p className="mt-7 max-w-[29rem] text-[13px] leading-5 text-pretty text-muted-foreground">Only you can see your sessions, and nothing of what's in them is stored here.</p>
    </div>
  );
}
