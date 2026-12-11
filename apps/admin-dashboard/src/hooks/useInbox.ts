import { useEffect, useState } from 'react';
import { fetchInbox, type InboxRow } from '../api';
import { everyWhileVisible } from '../utils/whileVisible';

type InboxState = { rows: InboxRow[]; total: number; loaded: boolean };

/*
 * One read for every screen that shows it (admin audit, 2026-12-11): the top bar's button, the
 * dashboard's card and the Needs attention page each ran a fetch and a timer of their own, so the
 * dashboard asked twice a minute. Now the first listener starts one, the rest share its answer, and
 * the last to leave stops it.
 */
let state: InboxState = { rows: [], total: 0, loaded: false };
const listeners = new Set<(s: InboxState) => void>();
let stop: (() => void) | null = null;

function set(next: InboxState) {
  state = next;
  for (const l of listeners) l(state);
}

async function load() {
  try {
    const r = await fetchInbox();
    if (listeners.size > 0) set({ rows: r.rows ?? [], total: r.total ?? 0, loaded: true });
  } catch {
    if (listeners.size > 0) set({ ...state, loaded: true });
  }
}

/** The "Needs attention" rows, refreshed every minute while the tab is looked at (feature 14). */
export function useInbox(): InboxState {
  const [value, setValue] = useState<InboxState>(state);
  useEffect(() => {
    listeners.add(setValue);
    setValue(state);
    if (listeners.size === 1) {
      void load();
      stop = everyWhileVisible(() => void load(), 60_000);
    }
    return () => {
      listeners.delete(setValue);
      if (listeners.size === 0) {
        stop?.();
        stop = null;
        state = { rows: [], total: 0, loaded: false };
      }
    };
  }, []);
  return value;
}
