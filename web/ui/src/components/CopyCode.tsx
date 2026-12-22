// Copy buttons for code in replies, and for whole messages (INF-1 r10).
// - CopyMessageButton: in the row under a message (the text of a user message, an answer's Markdown).
// - CodeBlockCopy: the button in a code block's header row, always visible; "Copy", then "Copied" for 1.5 s.
// - InlineCodeCopy: one floating button for all inline code (event delegation, mounted once in App).
//   Mouse or pen: it shows over the code's right end while the code is hovered or has keyboard focus,
//   overlapping it a little so moving onto the button never crosses a gap. Touch: a tap on the code
//   copies it and shows "Copied" there. Enter on focused code copies too. Code inside links and buttons
//   is left alone, and selecting code by hand still works (a click with the mouse doesn't copy).
// Both copy through lib/clipboard (works on plain HTTP) and say "Copied" only if it really copied.

import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { copyText } from "@/lib/clipboard";
import { cn } from "@/lib/utils";
import { CheckIcon, CopyIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

type Feedback = "idle" | "ok" | "fail";
const FEEDBACK_MS = 1500;

/** Copy `text` and show the result for 1.5 s. */
export function useCopy(): [Feedback, (text: string) => void] {
  const [state, setState] = useState<Feedback>("idle");
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = useCallback((text: string) => {
    // Called straight from the event handler: the fallback needs the click's user activation.
    void copyText(text).then((ok) => {
      setState(ok ? "ok" : "fail");
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setState("idle"), FEEDBACK_MS);
    });
  }, []);
  return [state, copy];
}

const words = { idle: "Copy", ok: "Copied", fail: "Couldn't copy" } as const;

export function CodeBlockCopy({ code }: { code: string }) {
  const [state, copy] = useCopy();
  const [hover, setHover] = useState(false);
  const Icon = state === "ok" ? CheckIcon : CopyIcon;
  return (
    <Tooltip open={hover || state !== "idle"} onOpenChange={setHover}>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={state === "idle" ? "Copy code" : words[state]}
          data-copy-button=""
          className="flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring/50"
          onClick={() => copy(code)}
        >
          <Icon className="size-3.5" aria-hidden />
        </button>
      </TooltipTrigger>
      <TooltipContent side="top">{words[state]}</TooltipContent>
    </Tooltip>
  );
}

/**
 * Copy a whole message, in the row under it: an icon button like its neighbours (size-7). The icon turns
 * into a check for 1.5 s; tooltip "Copy", then "Copied". Nothing around it moves.
 */
export function CopyMessageButton({ text, className, iconClassName = "size-4", side = "bottom" }: { /** A function: worked out on the click. */ text: string | (() => string); className?: string; iconClassName?: string; side?: "top" | "bottom" }) {
  const [state, copy] = useCopy();
  const [hover, setHover] = useState(false);
  const Icon = state === "ok" ? CheckIcon : CopyIcon;
  return (
    <Tooltip open={hover || state !== "idle"} onOpenChange={setHover}>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={state === "idle" ? "Copy message" : words[state]}
          className={cn("size-7 shrink-0 text-muted-foreground hover:text-foreground", className)}
          onClick={() => copy(typeof text === "string" ? text : text())}
        >
          <Icon className={iconClassName} aria-hidden />
        </Button>
      </TooltipTrigger>
      <TooltipContent side={side}>{words[state]}</TooltipContent>
    </Tooltip>
  );
}

/** Inline code that gets the floating button: in a reply, not inside a link, button or code block. */
const INLINE = '.markdown code[data-streamdown="inline-code"]';
function inlineCodeAt(node: EventTarget | null): HTMLElement | null {
  if (!(node instanceof Element)) return null;
  const code = node.closest<HTMLElement>(INLINE);
  if (!code || code.closest("a, button, pre, [data-copy-floating]")) return null;
  return code;
}

const BUTTON = 24; // px
const HIDE_DELAY = 150; // ms

export function InlineCodeCopy() {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [state, copy] = useCopy();
  const hideTimer = useRef(0);
  const overButton = useRef(false);
  const lastPointer = useRef<string>("mouse");
  const targetRef = useRef<HTMLElement | null>(null);
  const [announce, setAnnounce] = useState("");

  const place = useCallback((code: HTMLElement | null) => {
    if (!code || !code.isConnected) {
      targetRef.current = null;
      setTarget(null);
      setPos(null);
      return;
    }
    // The right end of the code's last line, the button sitting just above it and overlapping it by 6 px.
    const rects = code.getClientRects();
    const r = rects[rects.length - 1] ?? code.getBoundingClientRect();
    const left = Math.min(Math.max(4, r.right - BUTTON + 4), window.innerWidth - BUTTON - 4);
    const top = Math.max(4, r.top - BUTTON + 6);
    targetRef.current = code;
    setTarget(code);
    setPos({ left, top });
  }, []);

  const show = useCallback(
    (code: HTMLElement) => {
      window.clearTimeout(hideTimer.current);
      place(code);
    },
    [place],
  );
  const hideSoon = useCallback(() => {
    window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => {
      if (overButton.current) return;
      if (targetRef.current && targetRef.current === document.activeElement) return;
      place(null);
    }, HIDE_DELAY);
  }, [place]);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      lastPointer.current = e.pointerType;
      // Inline code is focusable for the keyboard, but focusing it on mousedown stops a drag from selecting
      // its text. So no tabindex while a pointer presses it; it's back once the pointer is up.
      const code = inlineCodeAt(e.target);
      if (code?.hasAttribute("tabindex")) {
        code.removeAttribute("tabindex");
        const back = () => window.setTimeout(() => code.setAttribute("tabindex", "0"));
        window.addEventListener("pointerup", back, { once: true, capture: true });
        window.addEventListener("pointercancel", back, { once: true, capture: true });
      }
    };
    const onOver = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      const code = inlineCodeAt(e.target);
      if (code) show(code);
    };
    const onOut = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      const from = inlineCodeAt(e.target);
      if (!from || inlineCodeAt(e.relatedTarget) === from) return;
      if (e.relatedTarget instanceof Element && e.relatedTarget.closest("[data-copy-floating]")) return;
      hideSoon();
    };
    const onFocusIn = (e: FocusEvent) => {
      const code = inlineCodeAt(e.target);
      if (code) show(code);
    };
    const onFocusOut = (e: FocusEvent) => {
      if (inlineCodeAt(e.target)) hideSoon();
    };
    const onClick = (e: MouseEvent) => {
      if (lastPointer.current !== "touch") return;
      const code = inlineCodeAt(e.target);
      if (!code) return;
      const sel = document.getSelection();
      if (sel && !sel.isCollapsed && code.contains(sel.anchorNode)) return; // selecting by hand
      show(code);
      copy(code.textContent ?? "");
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Enter" || e.repeat) return;
      const code = inlineCodeAt(e.target);
      if (!code) return;
      e.preventDefault();
      copy(code.textContent ?? "");
    };
    const onScroll = () => {
      if (targetRef.current) place(targetRef.current);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("pointerover", onOver);
    document.addEventListener("pointerout", onOut);
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    document.addEventListener("click", onClick);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onScroll);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("pointerover", onOver);
      document.removeEventListener("pointerout", onOut);
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
      document.removeEventListener("click", onClick);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
      window.clearTimeout(hideTimer.current);
    };
  }, [copy, hideSoon, place, show]);

  // Say the result to screen readers; after a touch copy, hide once "Copied" has been shown.
  useEffect(() => {
    if (state === "idle") {
      setAnnounce("");
      if (lastPointer.current === "touch" && !overButton.current) place(null);
      return;
    }
    setAnnounce(words[state]);
  }, [state, place]);

  // The code can be re-rendered away (a reply still streaming): then the button goes too.
  useEffect(() => {
    if (!target) return;
    const id = window.setInterval(() => {
      if (!target.isConnected) place(null);
    }, 500);
    return () => window.clearInterval(id);
  }, [target, place]);

  return createPortal(
    <>
      {target && pos && (
        <button
          type="button"
          tabIndex={-1}
          data-copy-floating=""
          aria-label={words[state]}
          style={{ left: pos.left, top: pos.top }}
          className={cn(
            "copy-floating fixed z-40 flex h-6 min-w-6 items-center justify-center gap-1 rounded-md border border-border bg-popover px-1 text-muted-foreground shadow-sm transition-colors hover:text-foreground",
            state !== "idle" && "px-1.5 text-[12px] text-foreground",
          )}
          onPointerEnter={() => {
            overButton.current = true;
            window.clearTimeout(hideTimer.current);
          }}
          onPointerLeave={(e) => {
            overButton.current = false;
            if (inlineCodeAt(e.relatedTarget) !== target) hideSoon();
          }}
          // Keep focus (and any selection) where it is.
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => copy(target.textContent ?? "")}
        >
          {state === "ok" ? <CheckIcon className="size-3" aria-hidden /> : state === "idle" && <CopyIcon className="size-3" aria-hidden />}
          {state !== "idle" && <span>{words[state]}</span>}
        </button>
      )}
      <span className="sr-only" aria-live="polite">
        {announce}
      </span>
    </>,
    document.body,
  );
}
