import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { everyWhileVisible } from './whileVisible';

function setHidden(hidden: boolean) {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') });
  document.dispatchEvent(new Event('visibilitychange'));
}

describe('everyWhileVisible', () => {
  beforeEach(() => { vi.useFakeTimers(); setHidden(false); });
  afterEach(() => { setHidden(false); vi.useRealTimers(); });

  it('runs on each tick while the tab is looked at', () => {
    const run = vi.fn();
    const stop = everyWhileVisible(run, 1000);
    vi.advanceTimersByTime(3000);
    expect(run).toHaveBeenCalledTimes(3);
    stop();
    vi.advanceTimersByTime(3000);
    expect(run).toHaveBeenCalledTimes(3);
  });

  it('rests while hidden and makes up one run on return', () => {
    const run = vi.fn();
    const stop = everyWhileVisible(run, 1000);
    setHidden(true);
    vi.advanceTimersByTime(5000);
    expect(run).not.toHaveBeenCalled();
    setHidden(false);
    expect(run).toHaveBeenCalledTimes(1);
    stop();
  });

  it('does not run on return when no tick was missed', () => {
    const run = vi.fn();
    const stop = everyWhileVisible(run, 1000);
    setHidden(true);
    setHidden(false);
    expect(run).not.toHaveBeenCalled();
    stop();
  });
});
