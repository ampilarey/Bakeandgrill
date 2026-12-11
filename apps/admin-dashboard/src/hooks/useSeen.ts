import { useEffect, useRef, useState, type RefObject } from 'react';

/**
 * True once the element has come near the screen (admin audit, 2026-12-11): a section far down a
 * long page asks the server only when someone scrolls towards it. Where the browser cannot tell
 * (old ones, the tests), it is true from the start, so nothing is ever left unloaded.
 */
export function useSeen<T extends Element>(margin = 400): [RefObject<T | null>, boolean] {
  const ref = useRef<T | null>(null);
  const [seen, setSeen] = useState(() => typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (seen) return;
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) { setSeen(true); io.disconnect(); }
    }, { rootMargin: `${margin}px 0px` });
    io.observe(el);
    return () => io.disconnect();
  }, [seen, margin]);
  return [ref, seen];
}
