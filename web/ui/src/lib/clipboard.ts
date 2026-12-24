// Copying text (INF-1 r10). The dev site is plain HTTP, where browsers turn navigator.clipboard off, so
// there's a fallback: a hidden textarea and document.execCommand("copy"), which still works there as
// long as it runs inside the click. Call copyText straight from the click handler, before any await.
// - It restores focus and the reader's selection, and doesn't scroll the page.
// - Inside a dialog the textarea goes into the dialog (a focus trap would refuse it outside).
// - Resolves true only if the text was really copied.

export interface ClipboardEnv {
  document: Document;
  navigator?: Navigator;
  isSecureContext?: boolean;
}

const defaultEnv = (): ClipboardEnv => ({
  document,
  navigator: typeof navigator !== "undefined" ? navigator : undefined,
  isSecureContext: typeof window !== "undefined" ? window.isSecureContext : false,
});

/** The fallback: synchronous, so it keeps the click's user activation. */
export function copyWithTextarea(text: string, env: ClipboardEnv = defaultEnv()): boolean {
  const doc = env.document;
  const active = doc.activeElement as HTMLElement | null;
  const sel = doc.getSelection?.() ?? null;
  const ranges: Range[] = [];
  if (sel) for (let i = 0; i < sel.rangeCount; i++) ranges.push(sel.getRangeAt(i));
  const host = (active?.closest?.("[role=dialog], [role=alertdialog]") as HTMLElement | null) ?? doc.body;

  const ta = doc.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.setAttribute("aria-hidden", "true");
  ta.tabIndex = -1;
  // Fixed at the top left, invisible, 16 px (iOS zooms into smaller text fields).
  Object.assign(ta.style, {
    position: "fixed", top: "0", left: "0", width: "1px", height: "1px", padding: "0", border: "0",
    opacity: "0", pointerEvents: "none", fontSize: "16px", contain: "strict",
  });
  host.appendChild(ta);
  let ok = false;
  try {
    ta.focus({ preventScroll: true });
    ta.select();
    ta.setSelectionRange(0, text.length); // iOS
    ok = doc.execCommand("copy");
  } catch {
    ok = false;
  } finally {
    ta.remove();
    if (sel) {
      sel.removeAllRanges();
      for (const r of ranges) sel.addRange(r);
    }
    if (active && typeof active.focus === "function" && active !== doc.body) active.focus({ preventScroll: true });
  }
  return ok;
}

/** Copy `text`. Resolves true if it was copied, false if not (say so quietly). */
export async function copyText(text: string, env: ClipboardEnv = defaultEnv()): Promise<boolean> {
  const clip = env.navigator?.clipboard;
  if (!env.isSecureContext || !clip?.writeText) return copyWithTextarea(text, env);
  try {
    await clip.writeText(text);
    return true;
  } catch {
    // Denied (a permission policy, a lost focus): the fallback may still work.
    return copyWithTextarea(text, env);
  }
}

/** Copies a text that has to be fetched first. Call it straight from the click: the promise keeps its place in the clipboard. */
export async function copyTextLater(text: Promise<string>): Promise<boolean> {
  if (canCopyLater()) {
    try {
      await navigator.clipboard.write([new ClipboardItem({ "text/plain": text.then((t) => new Blob([t], { type: "text/plain" })) })]);
      return true;
    } catch {
      // This browser wants the text at once: the click may still count.
    }
  }
  return text.then((t) => copyText(t), () => false);
}

const canCopyLater = () => typeof window !== "undefined" && window.isSecureContext && typeof ClipboardItem !== "undefined" && !!navigator.clipboard?.write;
/** Not over plain HTTP, and not in every browser. */
export const canCopyImages = canCopyLater;

/** Copies a picture, as PNG: the only format that every browser takes. */
export async function copyImage(url: string): Promise<boolean> {
  const png = async () => {
    const blob = await (await fetch(url)).blob();
    if (blob.type === "image/png") return blob;
    const bmp = await createImageBitmap(blob);
    const canvas = document.createElement("canvas");
    [canvas.width, canvas.height] = [bmp.width, bmp.height];
    canvas.getContext("2d")!.drawImage(bmp, 0, 0);
    bmp.close();
    return new Promise<Blob>((go, no) => canvas.toBlob((b) => (b ? go(b) : no(new Error("no picture"))), "image/png"));
  };
  try {
    await navigator.clipboard.write([new ClipboardItem({ "image/png": png() })]);
    return true;
  } catch {
    return false;
  }
}
