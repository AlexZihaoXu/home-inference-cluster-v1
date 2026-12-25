/** An hourglass that turns over again and again, for a reply that waits for its turn and while pi summarizes (index.css). After "hourglass" of
 * lucide-animated.com (pqoqubbw/icons, MIT, see ./LICENSE; the drawing is Lucide's, ISC), with its movement in CSS instead
 * of an animation library. */
export function HourglassIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      <g className="hourglass">
        <path d="M5 22h14" />
        <path d="M5 2h14" />
        <path d="M17 22v-4.172a2 2 0 0 0-.586-1.414L12 12l-4.414 4.414A2 2 0 0 0 7 17.828V22" />
        <path d="M7 2v4.172a2 2 0 0 0 .586 1.414L12 12l4.414-4.414A2 2 0 0 0 17 6.172V2" />
      </g>
    </svg>
  );
}
