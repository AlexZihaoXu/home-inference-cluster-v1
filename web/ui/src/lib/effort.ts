// What each effort level means, in a few words (one line in the picker's card).

const ABOUT: Record<string, string> = {
  none: "Answers right away.",
  minimal: "Thinks for a moment at most.",
  low: "Thinks briefly.",
  medium: "Balanced.",
  high: "Thinks longer, for harder questions.",
  xhigh: "Thinks the longest. Slowest.",
};

export function describeEffort(id: string, isDefault: boolean): string {
  return [ABOUT[id], isDefault ? "Default." : ""].filter(Boolean).join(" ");
}
