/** A brain whose lines draw themselves while it thinks (`on`, index.css). After "brain" of lucide-animated.com
 * (pqoqubbw/icons, MIT, see ./LICENSE; the drawing is Lucide's, ISC), with its movement in CSS instead of an animation library. */
export function BrainIcon({ on, className }: { on?: boolean; className?: string }) {
  const line = (d: string, kind: "stem" | "side" | "top" | "low") => <path d={d} pathLength={1} className={`brain-${kind}`} />;
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={className} data-thinks={on || undefined} aria-hidden>
      {line("M12 18V5", "stem")}
      {line("M15 13a4.17 4.17 0 0 1-3-4 4.17 4.17 0 0 1-3 4", "side")}
      {line("M12 5A3 3 0 1 1 17.598 6.5", "top")}
      {line("M12 5A3 3 0 1 0 6.402 6.5", "top")}
      <path d="M17.997 5.125a4 4 0 0 1 2.526 5.77" />
      {line("M18 18a4 4 0 0 0 2-7.464", "low")}
      <path d="M19.967 17.483A4 4 0 1 1 12 18a4 4 0 1 1-7.967-.517" />
      {line("M6 18a4 4 0 0 1-2-7.464", "low")}
      <path d="M6.003 5.125a4 4 0 0 0-2.526 5.77" />
    </svg>
  );
}
