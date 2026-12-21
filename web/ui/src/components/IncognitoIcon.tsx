// The incognito glyph from the reference (a hat and glasses), drawn here as an inline SVG.
export function IncognitoIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M3 11h18" />
      <path d="M5 11l1.6-5.2A1.5 1.5 0 0 1 8.4 4.8L12 6l3.6-1.2a1.5 1.5 0 0 1 1.8 1L19 11" />
      <circle cx="7.5" cy="16.5" r="2.75" />
      <circle cx="16.5" cy="16.5" r="2.75" />
      <path d="M10.25 16.5c1.1-.8 2.4-.8 3.5 0" />
    </svg>
  );
}
