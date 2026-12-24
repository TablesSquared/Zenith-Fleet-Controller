import type { Writable } from '../api';

export function store<T>(initial: T): Writable<T> {
  let value = initial;
  const subs = new Set<(v: T) => void>();
  return {
    get: () => value,
    set(next) {
      if (Object.is(next, value)) return;
      value = next;
      for (const fn of [...subs]) {
        try { fn(value); } catch (e) { console.error(e); } // [cheesecake] one bad subscriber must not break the rest
      }
    },
    subscribe(fn) {
      subs.add(fn);
      return () => { subs.delete(fn); };
    },
  };
}
