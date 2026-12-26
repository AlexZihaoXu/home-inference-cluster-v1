import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

/** Our own sizes (index.css), or text-13 would count as a colour. */
const twMerge = extendTailwindMerge({ extend: { theme: { text: ["content", "code", "11", "12", "13", "14", "15", "16", "17", "18", "20"], leading: ["l14", "l18", "l19", "l20", "l21", "l22", "l24", "l26", "l28"] } } });

// The classic shadcn helper (safety review: clsx + tailwind-merge instead of the `cn` package).
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
