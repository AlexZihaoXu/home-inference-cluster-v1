/** A pen that writes on a page, over and over while `on` (index.css). After "file-pen-line" of lucide-animated.com (pqoqubbw/icons,
 * MIT, see ./LICENSE; the drawing is Lucide's, ISC), with its movement in CSS instead of an animation library. */
export function WritingIcon({ on, className }: { on?: boolean; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" className={className} data-writes={on || undefined} aria-hidden>
      <path d="m18 5-2.414-2.414A2 2 0 0 0 14.172 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2" />
      <path className="writing-pen" d="M21.378 12.626a1 1 0 0 0-3.004-3.004l-4.01 4.012a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506z" />
      <path className="writing-line" d="M8 18h5" pathLength={5} />
    </svg>
  );
}
