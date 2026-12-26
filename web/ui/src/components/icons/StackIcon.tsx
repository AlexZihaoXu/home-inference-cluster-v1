/** Things on top of each other: what goes on beside the conversation. When a mouse comes to its button they give way for a moment, one after the
 * other (index.css). After "square-stack" of lucide-animated.com (pqoqubbw/icons, MIT, see ./LICENSE; the drawing is Lucide's, ISC), with its
 * movement in CSS instead of an animation library. */
export function StackIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      <path className="stack-back" d="M4 10c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h4c1.1 0 2 .9 2 2" />
      <path className="stack-middle" d="M10 16c-1.1 0-2-.9-2-2v-4c0-1.1.9-2 2-2h4c1.1 0 2 .9 2 2" />
      <rect className="stack-front" width="8" height="8" x="14" y="14" rx="2" />
    </svg>
  );
}
