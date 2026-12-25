const svg = { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" } as const;

/** A workflow of pi. While `on`, its parts light up one after the other (remote.css). The drawing is Lucide's "network" (ISC). */
export function FlowIcon({ on, className }: { on?: boolean; className?: string }) {
  return (
    <svg {...svg} className={className} data-flows={on || undefined} aria-hidden>
      <rect x="9" y="2" width="6" height="6" rx="1" />
      <path d="M12 12V8" />
      <path d="M5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3" />
      <rect x="2" y="16" width="6" height="6" rx="1" />
      <rect x="16" y="16" width="6" height="6" rx="1" />
    </svg>
  );
}

/** Several at once: one line that becomes three. While `on`, something runs along them. */
export function TogetherIcon({ on, className }: { on?: boolean; className?: string }) {
  return (
    <svg {...svg} className={className} data-flows={on || undefined} aria-hidden>
      <path d="M3 12h18" pathLength={1} />
      <path d="M7 12c4 0 3-7 8-7h6" pathLength={1} />
      <path d="M7 12c4 0 3 7 8 7h6" pathLength={1} />
    </svg>
  );
}

/** One step after the other. While `on`, each lights up in its turn. */
export function StepByStepIcon({ on, className }: { on?: boolean; className?: string }) {
  return (
    <svg {...svg} className={className} data-flows={on || undefined} aria-hidden>
      <path d="M4 12h16" />
      <circle cx="4" cy="12" r="2" fill="currentColor" />
      <circle cx="12" cy="12" r="2" fill="currentColor" />
      <circle cx="20" cy="12" r="2" fill="currentColor" />
    </svg>
  );
}
