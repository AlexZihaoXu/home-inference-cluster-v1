// What people have on their screens right now, as their pages say it: who looks at a session needs no notification about it. In
// memory only, and forgotten soon.

/** A page says it every 30 s. */
export const SEEN_MS = 75_000;
/** Pages that count for one person; then the oldest go. */
const MAX_PAGES = 20;

export class Seen {
  private readonly people = new Map<string, Map<string, { path: string; at: number }>>();

  constructor(private readonly now: () => number = Date.now) {}

  /** `page`: which one it is. `path`: what it shows; null: nobody sees it. */
  says(user: string, page: string, path: string | null) {
    const pages = this.people.get(user) ?? new Map<string, { path: string; at: number }>();
    pages.delete(page); // to the end
    if (path !== null) pages.set(page, { path, at: this.now() });
    for (const [p, { at }] of pages) if (pages.size > MAX_PAGES || this.now() - at >= SEEN_MS) pages.delete(p);
    if (pages.size) this.people.set(user, pages);
    else this.people.delete(user);
  }

  sees = (user: string, path: string): boolean => [...(this.people.get(user)?.values() ?? [])].some((p) => p.path === path && this.now() - p.at < SEEN_MS);
}
