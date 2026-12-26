// What a run of Python shows: in its opened step the code, what came out and the pictures; the pictures also in the answer,
// because the steps fold away once the reply is done. While the model writes the code and while it runs, both grow in small
// boxes that follow their end, like a thought.

import { FileMenu } from "@/files/FileMenu";
import { LiveCode } from "@/files/LiveCode";
import type { PythonStepView, Step } from "@/lib/api";
import { IN_CHAT, isTiny, times } from "@/lib/tiny";
import { cn } from "@/lib/utils";
import "@/remote/remote.css";
import { useMemo, useState } from "react";
import { ColoredCode } from "./ColoredCode";
import { ImagePreview } from "./ImagePreview";
import "./python.css";

type Shown = NonNullable<PythonStepView["pictures"]>;

/** "0.5 s", "12 s" */
const took = (ms: number) => `${ms < 9950 ? Math.max(0.1, ms / 1000).toFixed(1) : Math.round(ms / 1000)} s`;

const noEnd = (s: string | undefined) => s?.replace(/\s+$/, "") ?? "";
/** The code, as far as it's written. */
export const codeOf = (s: Step) => noEnd(typeof s.args.code === "string" ? s.args.code : s.live?.code);

/** `box`: it's going on, or was just now: short, or tall. */
export function PythonDetails({ step, box }: { step: Step; box?: "short" | "tall" }) {
  const v = step.view?.kind === "python" ? step.view : null;
  const code = codeOf(step);
  const text = v ? [v.output?.replace(/\n+$/, ""), v.value, v.ended === "not run" ? undefined : v.error].filter(Boolean).join("\n") : noEnd(step.live?.output);
  return (
    <div className="flex min-w-0 flex-col gap-2 pt-1.5 pb-2 text-13 text-muted-foreground">
      {box ? (
        <div className="remote-out python-box" data-box={box}>
          <LiveCode text={code} language="python" done={step.stage !== "writing"} pinned={box === "short"} label="Code" className="remote-out-scroll thin-scroll" />
          {text && <LiveCode text={text} language="" done={!!v} pinned={box === "short"} label="Output" className="remote-out-scroll python-out thin-scroll" />}
        </div>
      ) : (
        <div className="remote-out">
          <div className="remote-out-scroll thin-scroll" tabIndex={0} role="group" aria-label="Code"><pre><ColoredCode text={code} language="python" /></pre></div>
          {text && <div className="remote-out-scroll python-out thin-scroll" tabIndex={0} role="group" aria-label="Output"><pre>{text}</pre></div>}
        </div>
      )}
      {box !== "short" && <After step={step} nothing={!text} />}
    </div>
  );
}

/** What stands under the box. */
function After({ step, nothing }: { step: Step; nothing: boolean }) {
  const v = step.view?.kind === "python" ? step.view : null;
  const what = v?.ended === "not run" ? v.error : v && nothing && !v.pictures?.length && !v.made?.length && v.ended === "done" ? "Nothing was printed." : null;
  return (
    <>
      {what && <p className="break-words">{what}</p>}
      {!!v?.pictures?.length && <Pictures pictures={v.pictures} small />}
      {!!v?.made?.length && <p className="break-words">Saved {v.made.map((m) => m.path).join(", ")}</p>}
      {v?.notes?.map((n) => <p key={n} className="break-words">{n}</p>)}
      <p>{[v?.how ?? "Python in WebAssembly", "no internet", ...(v?.ms !== undefined ? [took(v.ms)] : [])].join(", ")}</p>
    </>
  );
}

/** The pictures of a reply's runs. `live`: new ones fade in. */
export function RunPictures({ steps, live, className }: { steps: readonly Step[]; live: boolean; className?: string }) {
  const pictures = useMemo(() => picturesOf(steps), [steps]);
  if (!pictures.length) return null;
  return <Pictures pictures={pictures} live={live} className={className} />;
}
export const picturesOf = (steps: readonly Step[]): Shown => steps.flatMap((s) => (s.status === "done" && s.view?.kind === "python" ? (s.view.pictures ?? []) : []));

function Pictures({ pictures, small, live, className }: { pictures: Shown; small?: boolean; live?: boolean; className?: string }) {
  const [at, setAt] = useState<number | null>(null);
  return (
    <div className={cn("not-prose python-pictures", className)} data-small={small || undefined} data-many={pictures.length > 1 || undefined}>
      {pictures.map((p, i) => <Picture key={p.id} picture={p} live={!!live} onOpen={() => setAt(i)} />)}
      <ImagePreview images={pictures.map((p) => ({ src: `/api/attachments/${p.id}`, alt: "Picture made with Python", save: `/api/attachments/${p.id}?save` }))} at={at} onAt={setAt} />
    </div>
  );
}

function Picture({ picture: p, live, onOpen }: { picture: Shown[number]; live: boolean; onOpen: () => void }) {
  const [appears] = useState(live);
  const src = `/api/attachments/${p.id}`;
  const tiny = isTiny(p.width, p.height), k = tiny ? times(p.width, p.height, IN_CHAT) : 1;
  return (
    <FileMenu about={{ kind: "picture", src, save: `${src}?save` }} open={false} onOpen={onOpen}>
    <button type="button" className="python-picture has-menu" data-in={appears || undefined} data-tiny={tiny || undefined} aria-label="Show the picture large" onClick={onOpen} style={{ "--w": p.width * k, "--h": p.height * k } as React.CSSProperties}>
      <img src={src} alt="Picture made with Python" width={p.width} height={p.height} decoding="async" draggable={false} />
    </button>
    </FileMenu>
  );
}
