const DOTS = [[6.5, 12.5], [8.5, 7.5], [13.5, 6.5], [17.5, 10.5]] as const;

/** A palette that is drawn, gets its colours one by one, and starts again (index.css). After "palette" of lucide-animated.com
 * (pqoqubbw/icons, MIT, see ./LICENSE; the drawing is Lucide's, ISC), with its movement in CSS instead of an animation library. */
export function PaletteIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      <path className="palette-outline" pathLength={1} d="M12 2a1 1 0 0 0 0 20l.25 0a1.75 1.75 0 0 0 1.4-2.8l-.3-.4a1.75 1.75 0 0 1 1.4-2.8h2.25a5 5 0 0 0 5-5 10 9 0 0 0-10-9z" />
      {DOTS.map(([cx, cy], i) => <circle key={i} className="palette-dot" style={{ animationDelay: `${i * 90}ms` }} cx={cx} cy={cy} r=".5" fill="currentColor" />)}
    </svg>
  );
}
