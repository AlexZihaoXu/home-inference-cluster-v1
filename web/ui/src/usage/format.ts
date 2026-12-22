// Numbers on the usage pages: short, with the exact ones a hover or tap away.

const whole = new Intl.NumberFormat("en-US");
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumSignificantDigits: 3 });
const cents = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

export const exact = (n: number) => whole.format(n);
/** Below this a number is short enough as it is. */
export const isShort = (n: number) => n < 10_000;
/** "9,999", "12.9K", "1.2M". */
export const short = (n: number) => (isShort(n) ? whole.format(n) : compact.format(n));

/** "12%", "<1%"; nothing for nothing. */
export function percent(share: number): string {
  if (share <= 0) return "0%";
  if (share < 0.01) return "<1%";
  if (share > 0.99 && share < 1) return ">99%";
  return `${Math.round(share * 100)}%`;
}

/** "$1.84", "$1,234", "<$0.01". */
export function money(usd: number): string {
  if (usd > 0 && usd < 0.01) return "<$0.01";
  return usd < 1000 ? cents.format(usd) : dollars.format(usd);
}

/** "12% more", "3 times as much", "about the same". */
export function change(now: number, before: number): { text: string; direction: "up" | "down" | null } {
  const ratio = now / before;
  if (Math.abs(ratio - 1) < 0.005) return { text: "about the same as", direction: null };
  if (ratio >= 3) return { text: `${ratio < 10 ? Math.round(ratio * 10) / 10 : short(Math.round(ratio))} times as much as`, direction: "up" };
  return ratio > 1 ? { text: `${Math.round((ratio - 1) * 100)}% more than`, direction: "up" } : { text: `${Math.round((1 - ratio) * 100)}% less than`, direction: "down" };
}
