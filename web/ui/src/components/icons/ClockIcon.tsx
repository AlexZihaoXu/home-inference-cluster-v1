/** A scheduled job of pi. While `on`, its long hand goes round (index.css). The drawing is Lucide's "clock" (ISC). */
export function ClockIcon({ on, className }: { on?: boolean; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={className} data-ticks={on || undefined} aria-hidden>
      <circle cx="12" cy="12" r="10" />
      <path d="M12 12l4 2" />
      <path className="clock-hand" d="M12 6v6" />
    </svg>
  );
}
