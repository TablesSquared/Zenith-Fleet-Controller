import { useEffect, useRef, useState } from 'react';
import type { Readable } from '../api';

// [cheesecake] re-render only when the JSON of read() changes, at most 10 Hz
export function useLive<T>(read: () => T, stores: Readable<unknown>[], everyMs = 0): T {
  const [, bump] = useState(0);
  const ref = useRef(read);
  ref.current = read;
  const value = read();
  const shown = useRef('');
  shown.current = JSON.stringify(value) ?? '';
  useEffect(() => {
    let timer = 0, last = 0;
    const check = () => {
      timer = 0;
      last = performance.now();
      if ((JSON.stringify(ref.current()) ?? '') !== shown.current) bump((n) => n + 1);
    };
    const poke = () => { if (!timer) timer = window.setTimeout(check, Math.max(0, 100 - (performance.now() - last))); };
    const offs = stores.map((s) => s.subscribe(poke));
    const tick = everyMs ? window.setInterval(poke, everyMs) : 0;
    poke();
    return () => { offs.forEach((off) => off()); clearTimeout(timer); clearInterval(tick); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return value;
}
