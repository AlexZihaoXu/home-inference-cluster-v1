// Typing anywhere on the page goes to the message box, like clicking into it first: unless the keys are meant for
// something else (another field, a slider, an open dialog or menu, a shortcut).

export interface KeyInfo {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  isComposing: boolean;
  defaultPrevented: boolean;
  /** AltGr types characters on many keyboards ("@", "€"), though it reports Ctrl and Alt. */
  altGraph: boolean;
}

/** Does this key start text? A space doesn't (it scrolls the page or presses the focused button), except to go on
 * with a draft (`draft`: the box has text and nothing else is focused); Ctrl/Cmd+V does. */
export function startsText(k: KeyInfo, draft = false): boolean {
  if (k.defaultPrevented || k.isComposing) return false;
  const command = (k.ctrlKey || k.metaKey) && !k.altGraph;
  if (command) return !k.altKey && k.key.toLowerCase() === "v";
  if (k.altKey && !k.altGraph) return false;
  if (k.key === "Dead" || k.key === "Process") return true; // accents and input methods
  return [...k.key].length === 1 && (draft || k.key.trim() !== "");
}

const TAKES_KEYS =
  'input, textarea, select, iframe, [contenteditable]:not([contenteditable="false"]), [role="slider"], [role="spinbutton"], [role="textbox"], [role="combobox"], [role="listbox"], [role="menu"]';
const OPEN_LAYER = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

/** Is the focus somewhere that uses typed keys itself, or is a dialog, card or menu open? */
export function keysAreTaken(doc: Document): boolean {
  const el = doc.activeElement;
  if (el && el !== doc.body && el.closest(TAKES_KEYS)) return true;
  return [...doc.querySelectorAll(OPEN_LAYER)].some((e) => e.getAttribute("data-state") !== "closed");
}

/** Listens for the whole page; returns the cleanup. The browser then puts the typed character into the box itself. */
export function typeToFocus(box: () => HTMLTextAreaElement | null): () => void {
  const onKey = (e: KeyboardEvent) => {
    const el = box();
    if (!el || el.disabled) return;
    const draft = el.value !== "" && (!document.activeElement || document.activeElement === document.body);
    if (!startsText({ key: e.key, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, isComposing: e.isComposing, defaultPrevented: e.defaultPrevented, altGraph: e.getModifierState("AltGraph") }, draft)) return;
    if (keysAreTaken(document)) return;
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
  };
  document.addEventListener("keydown", onKey);
  return () => document.removeEventListener("keydown", onKey);
}
