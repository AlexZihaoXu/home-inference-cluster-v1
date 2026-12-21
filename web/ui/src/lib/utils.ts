import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

// The classic shadcn helper (safety review: clsx + tailwind-merge instead of the `cn` package).
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
