/**
 * A timer that rests while the tab is hidden (admin audit, 2026-12-11: Needs attention, the health
 * banner, Orders, Delivery and the kitchen screen kept asking the server from a phone in a pocket).
 * A tick that falls while hidden is skipped and made up once, the moment the tab is looked at again.
 * Returns the stop function.
 */
export function everyWhileVisible(run: () => void, ms: number): () => void {
  let missed = false;
  const hidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';
  const timer = setInterval(() => {
    if (hidden()) { missed = true; return; }
    run();
  }, ms);
  const onVisible = () => {
    if (hidden() || !missed) return;
    missed = false;
    run();
  };
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
  return () => {
    clearInterval(timer);
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
  };
}
