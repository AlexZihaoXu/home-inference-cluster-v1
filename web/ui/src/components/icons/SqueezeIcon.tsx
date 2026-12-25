/** Two arrows that press on what is between them, again and again while `on` (index.css). The drawing is Lucide's "fold-vertical" (ISC). */
export function SqueezeIcon({ on, className }: { on?: boolean; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={className} data-squeezes={on || undefined} aria-hidden>
      <g className="squeeze-down"><path d="M12 2v6" /><path d="m15 5-3 3-3-3" /></g>
      <path d="M4 12H2" /><path d="M10 12H8" /><path d="M16 12h-2" /><path d="M22 12h-2" />
      <g className="squeeze-up"><path d="M12 22v-6" /><path d="m15 19-3-3-3 3" /></g>
    </svg>
  );
}
