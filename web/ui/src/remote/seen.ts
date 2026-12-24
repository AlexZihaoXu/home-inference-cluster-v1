// The pictures of a conversation that pi has: what was pasted there, and what the model looked at. The page asks for one when it
// comes into sight, a few at a time, and keeps it in memory: the server has none of them.

const AT_ONCE = 3, MOST = 60, AGAIN_MS = 2500, TRIES = 3;
const kept = new Map<string, Promise<string>>();
const waiting: Array<() => void> = [];
let busy = 0;

async function turn(): Promise<void> {
  if (busy >= AT_ONCE) await new Promise<void>((go) => waiting.push(go));
  else busy++;
}
function done() {
  const next = waiting.shift();
  if (next) next();
  else busy--;
}

async function load(url: string): Promise<string> {
  for (let n = 1; ; n++) {
    await turn();
    let status = 0;
    try {
      const r = await fetch(url);
      if (r.ok) return URL.createObjectURL(await r.blob());
      status = r.status;
      void r.body?.cancel();
    } catch {
      // the connection
    } finally {
      done();
    }
    // Too many at once, or no answer yet: worth another try. Anything else stays as it is.
    if (n >= TRIES || (status !== 0 && status !== 429 && status !== 504)) throw new Error("not there");
    await new Promise((r) => setTimeout(r, AGAIN_MS * n));
  }
}

const urlOf = (session: string, item: string, n: number) => `/api/remote/${encodeURIComponent(session)}/picture?item=${encodeURIComponent(item)}&n=${n}`;

/** How many places on the page show a picture: one that is shown stays, however many there are. */
const shown = new Map<string, number>();
function tidy() {
  for (const [url, picture] of kept) {
    if (kept.size <= MOST) return;
    if (shown.has(url)) continue;
    kept.delete(url);
    void picture.then((old) => URL.revokeObjectURL(old), () => {});
  }
}

/** Says that a picture has a place on the page, until what it returns is called. */
export function hold(session: string, item: string, n: number): () => void {
  const url = urlOf(session, item, n);
  shown.set(url, (shown.get(url) ?? 0) + 1);
  return () => {
    const left = (shown.get(url) ?? 1) - 1;
    if (left) shown.set(url, left);
    else shown.delete(url);
    tidy();
  };
}

/** The address of the nth picture of an item, once it's here. */
export function seen(session: string, item: string, n: number): Promise<string> {
  const url = urlOf(session, item, n);
  const had = kept.get(url);
  if (had) return had;
  const p = load(url);
  kept.set(url, p);
  p.catch(() => kept.delete(url));
  tidy();
  return p;
}
