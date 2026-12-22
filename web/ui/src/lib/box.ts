// A value that changes with every new letter, for components deep inside a big tree. As a React context it would cost a
// walk through everything below it each time, to find who reads it. A Box is a context value that stays the same: who
// reads it draws again when it's told to.

import { useLayoutEffect, useReducer, useRef } from "react";

export interface Box<T> {
  value: T;
  readers: Set<() => void>;
}

/** Holds `value`. Its readers draw again before the browser paints. */
export function useBox<T>(value: T): Box<T> {
  const box = useRef<Box<T> | null>(null);
  box.current ??= { value, readers: new Set() };
  const b = box.current;
  b.value = value;
  useLayoutEffect(() => {
    for (const fn of [...b.readers]) fn();
  }, [b, value]);
  return b;
}

export function useBoxed<T>(box: Box<T>): T {
  const [, again] = useReducer((n: number) => n + 1, 0);
  const shown = useRef(box.value);
  shown.current = box.value;
  useLayoutEffect(() => {
    const check = () => {
      if (shown.current !== box.value) again();
    };
    box.readers.add(check);
    check();
    return () => void box.readers.delete(check);
  }, [box]);
  return box.value;
}
