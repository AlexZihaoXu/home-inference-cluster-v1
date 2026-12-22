// Loading and saving a file's text. A text never changes under its id, so it's loaded once.

import { api } from "@/lib/api";
import { standalone } from "@/three/prepare";
import { threeSource } from "@/three/source";
import { useEffect, useState } from "react";
import { kindOf } from "./model";

const MAX_KEPT = 40;
const kept = new Map<string, string>();
export function keepText(id: string, text: string) {
  kept.delete(id);
  kept.set(id, text);
  while (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value!);
}

export async function loadText(chatId: string, id: string): Promise<string> {
  const have = kept.get(id);
  if (have !== undefined) return have;
  const { content } = await api.fileText(chatId, id);
  keepText(id, content);
  return content;
}

export interface Loaded { id: string; text: string }
/** The text of a version. Until it's here, the one before it stays. */
export function useFileText(chatId: string, id: string | null): { loaded: Loaded | null; error: string | null; retry: () => void } {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const have = id === null ? undefined : kept.get(id);
  useEffect(() => {
    if (id === null) return;
    let gone = false;
    setError(null);
    loadText(chatId, id).then(
      (text) => !gone && setLoaded({ id, text }),
      (err: Error) => !gone && setError(err.message),
    );
    return () => {
      gone = true;
    };
  }, [chatId, id, tries]);
  return { loaded: id !== null && have !== undefined ? { id, text: have } : loaded, error, retry: () => setTries((n) => n + 1) };
}

/** Saves a text on the reader's device. Made here from the text, and never as something a browser would run. A page that
 * uses Three.js gets the library inside, so it also works there. */
export async function saveFile(name: string, text: string) {
  // Without the library the page is still as it was written.
  if (kindOf(name) === "page") text = await standalone(text, threeSource).catch(() => text);
  const url = URL.createObjectURL(new Blob([text], { type: "application/octet-stream" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.hidden = true;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
