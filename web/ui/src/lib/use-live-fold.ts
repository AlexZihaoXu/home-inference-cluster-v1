// A row whose content grows while the reader looks at it: a thought, code being written and what it prints. Meanwhile it's open and
// never closes: a click switches between a short box that follows the end and a tall one. Then it folds by itself, unless it was
// made tall: that reader is reading. Afterwards it opens and closes like any other row.

import { useControllableState } from "@radix-ui/react-use-controllable-state";
import { useCallback, useEffect, useRef, useState } from "react";

export interface LiveFold {
  isOpen: boolean;
  /** Shown in its box: while it grows, and after that until it's opened anew. So folding starts from the box instead of first
   * jumping to the full content, and a tall box keeps its place. */
  boxed: boolean;
  tall: boolean;
  /** Whether the row says that it's open: while it grows, that is the tall box. */
  expanded: boolean;
  setIsOpen: (open: boolean) => void;
  onOpenChange: (open: boolean) => void;
}

interface Options {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Just before the box changes between short and tall. */
  beforeSwitch?: () => void;
}

export function useLiveFold(grows: boolean, { open, defaultOpen, onOpenChange, beforeSwitch }: Options = {}): LiveFold {
  const [isOpen, setIsOpen] = useControllableState<boolean>({ defaultProp: defaultOpen ?? grows, onChange: onOpenChange, prop: open });
  const [tall, setTall] = useState(false);
  const [keepBox, setKeepBox] = useState(grows);
  if (grows && !keepBox) setKeepBox(true);
  const grew = useRef(grows);
  useEffect(() => {
    if (grows && !grew.current) setIsOpen(true);
    if (!grows && grew.current && !tall) setIsOpen(false);
    grew.current = grows;
  }, [grows, setIsOpen, tall]);
  const before = useRef(beforeSwitch);
  before.current = beforeSwitch;
  const toggle = useCallback((o: boolean) => {
    if (grows) {
      before.current?.();
      setTall((t) => !t);
      return;
    }
    if (o) {
      setKeepBox(false);
      setTall(false);
    }
    setIsOpen(o);
  }, [setIsOpen, grows]);
  return { isOpen: grows || !!isOpen, boxed: grows || keepBox, tall, expanded: grows ? tall : !!isOpen, setIsOpen, onOpenChange: toggle };
}
