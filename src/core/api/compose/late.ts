import { KodaError } from '../../kernel';

/**
 * A module that another module needs before it is built (agents ↔ conversations, settings →
 * agents). The port reads it at call time; a call before `compose` sets it fails `core.internal`.
 */
export interface Late<T> {
  set(value: T): void;
  get(): T;
  /** True once `set` ran (a reader that has a safe default before then). */
  isSet(): boolean;
}

export function late<T>(name: string): Late<T> {
  let value: T | undefined;
  return {
    set(next) {
      value = next;
    },
    get() {
      if (value === undefined)
        throw new KodaError('core.internal', { detail: `${name} not wired` });
      return value;
    },
    isSet: () => value !== undefined,
  };
}
