import { useLayoutEffect, useRef, type RefObject } from 'react';

/** The value of the last render, for code that goes on after an answer of the Core. */
export function useLatest<T>(value: T): RefObject<T> {
  const ref = useRef(value);
  useLayoutEffect(() => {
    ref.current = value;
  });
  return ref;
}
