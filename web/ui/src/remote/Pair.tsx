// Before anything can be sent to a computer: the code that pi shows there. The server doesn't know it; pi checks it.

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { KeyRoundIcon, LoaderCircleIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { remote } from "./calls";
import { CODE_LENGTH, codeOf, inPairs, wait as inWords } from "./words";

type Said = { text: string; bad: boolean } | null;

/** `isNew`: this computer was never here before. Any that wasn't allowed yet could be someone else's, with a name one knows, so the sentence about the code always stands there. */
export function Pair({ id, where, isNew, off }: { id: string; where: string; isNew: boolean; off: boolean }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<Said>(null);
  /** When the next try is allowed, in performance.now() time. */
  const [until, setUntil] = useState(0);
  const [left, setLeft] = useState(0);
  const [shakes, setShakes] = useState(0);
  const field = useRef<HTMLInputElement>(null);
  const caret = useRef<number | null>(null);

  useEffect(() => {
    if (!until) return;
    const tick = () => {
      const s = Math.ceil((until - performance.now()) / 1000);
      setLeft(Math.max(0, s));
      if (s <= 0) setUntil(0);
    };
    tick();
    const t = setInterval(tick, 250);
    return () => clearInterval(t);
  }, [until]);

  // The gaps between the pairs come and go; the caret stays behind the letter it was behind.
  useLayoutEffect(() => {
    const n = caret.current;
    if (n === null) return;
    caret.current = null;
    const at = inPairs(code.slice(0, n)).length;
    field.current?.setSelectionRange(at, at);
  }, [code]);

  const waiting = until > 0;
  const blocked = busy || waiting || off;
  const submit = async () => {
    if (blocked || code.length < CODE_LENGTH) return;
    setBusy(true);
    setSaid(null);
    try {
      const a = await remote.code(id, code);
      if (a.ok) return; // the reply box takes this one's place once pi says so
      setShakes((n) => n + 1);
      setCode("");
      const s = Math.ceil(a.wait ?? 0);
      if (s > 0) setUntil(performance.now() + s * 1000);
      if (a.left === 0 && !s) setSaid({ text: `This code doesn't work any more. Type /remote in pi on ${where} for a new one.`, bad: true });
      else setSaid({ text: `That isn't the code.${a.left ? ` ${a.left === 1 ? "1 try" : `${a.left} tries`} left.` : ""}`, bad: true });
      requestAnimationFrame(() => field.current?.focus());
    } catch (err) {
      setSaid({ text: (err as Error).message, bad: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="remote-in"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <label htmlFor="remote-code" className="block px-2 pt-1 pb-3 text-[14px] leading-5 text-pretty">
        To reply from here, type the code that pi shows on {where}.
        <span className="mt-1 block text-muted-foreground">{isNew ? "This computer is new here: only" : "Only"} type the code you see on your own screen in pi.</span>
      </label>
      <div key={shakes} className={cn("flex items-center rounded-[28px] border bg-card p-2 pl-4 shadow-[0_2px_12px_rgba(0,0,0,0.05)] transition-colors focus-within:border-ring", shakes > 0 && "remote-no")}>
        <KeyRoundIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <input
          ref={field}
          id="remote-code"
          value={inPairs(code)}
          onChange={(e) => {
            const before = codeOf(e.target.value.slice(0, e.target.selectionStart ?? undefined));
            caret.current = before.length;
            setCode(codeOf(e.target.value));
            if (said && !waiting) setSaid(null);
          }}
          disabled={busy || waiting || off}
          placeholder="K7 42 QM"
          aria-describedby="remote-code-note"
          autoComplete="off"
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="done"
          className="h-9 min-w-0 flex-1 bg-transparent px-3 font-mono text-[17px] tracking-[0.08em] outline-none placeholder:text-muted-foreground/55 disabled:opacity-50"
        />
        <Button type="submit" disabled={blocked || code.length < CODE_LENGTH} className="rounded-full px-4">
          {busy && <LoaderCircleIcon className="animate-spin" aria-hidden />}
          Allow replies
        </Button>
      </div>
      <p id="remote-code-note" role="status" className={cn("px-2 pt-2 text-[13px] leading-5 text-pretty", said?.bad ? "text-destructive" : "text-muted-foreground")}>
        {waiting ? (
          <>
            {said?.text} <span className="tabular-nums">Try again in {inWords(Math.max(1, left))}.</span>
          </>
        ) : (
          (said?.text ?? "Only needed once on that computer. After that, pi does there what you ask for here.")
        )}
      </p>
    </form>
  );
}
