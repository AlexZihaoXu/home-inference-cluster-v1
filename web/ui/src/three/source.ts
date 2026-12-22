// The text of the Three.js script (three-plugin.ts), loaded from our own server when the first page needs it.

declare const __THREE_URL__: string;

let loading: Promise<string> | null = null;

export function threeSource(): Promise<string> {
  loading ??= fetch(__THREE_URL__).then(async (r) => {
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.text();
  }).catch((err: unknown) => {
    loading = null; // the next page tries again
    throw err;
  });
  return loading;
}
