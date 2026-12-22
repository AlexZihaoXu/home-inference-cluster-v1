import { useLayoutEffect, useRef } from "react";

/** The same function on every render, calling the newest `fn`: for handlers of memoized components. */
export function useStable<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const newest = useRef(fn);
  useLayoutEffect(() => {
    newest.current = fn;
  });
  return useRef((...args: A) => newest.current(...args)).current;
}
