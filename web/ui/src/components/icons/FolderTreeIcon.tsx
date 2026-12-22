const PATHS = [
  "M20 10a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1h-2.5a1 1 0 0 1-.8-.4l-.9-1.2A1 1 0 0 0 15 3h-2a1 1 0 0 0-1 1v5a1 1 0 0 0 1 1Z",
  "M3 5a2 2 0 0 0 2 2h3",
  "M20 21a1 1 0 0 0 1-1v-3a1 1 0 0 0-1-1h-2.9a1 1 0 0 1-.88-.55l-.42-.85a1 1 0 0 0-.92-.6H13a1 1 0 0 0-1 1v5a1 1 0 0 0 1 1Z",
  "M3 3v13a2 2 0 0 0 2 2h3",
];

/** A tree of folders that is drawn part by part, once, when it appears with `draws` (index.css): listing files is over in
 * no time. After "folder-tree" of lucide-animated.com (pqoqubbw/icons, MIT, see ./LICENSE; the drawing is Lucide's, ISC),
 * with its movement in CSS instead of an animation library. */
export function FolderTreeIcon({ draws, className }: { draws?: boolean; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      {PATHS.map((d, i) => <path key={i} d={d} pathLength={1} className={draws ? "tree-part" : undefined} style={draws ? { animationDelay: `${100 + i * 300}ms` } : undefined} />)}
    </svg>
  );
}
