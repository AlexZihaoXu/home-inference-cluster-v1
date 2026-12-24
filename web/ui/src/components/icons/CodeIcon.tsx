/** Code that runs: the brackets breathe and the stroke between them sways while `on` (index.css). The drawing is Lucide's "code-xml" (ISC). */
export function CodeIcon({ on, className }: { on?: boolean; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={className} data-runs={on || undefined} aria-hidden>
      <path className="code-right" d="m18 16 4-4-4-4" />
      <path className="code-left" d="m6 8-4 4 4 4" />
      <path className="code-stroke" d="m14.5 4-5 16" />
    </svg>
  );
}
