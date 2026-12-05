import { useCallback, useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { Btn, ErrorMsg, Spinner } from './SharedUI';
import { addItemOtherName, getItemOtherNames, removeItemOtherName, type ItemOtherName } from '../api/operations';
import { inputFont } from '../utils/cssVars';

/*
 * An inventory item's other names. Owner, 2026-12-05: a bakery's receipt says "Kundi Big" for
 * bread crumbs, "some shops use local name or their own name… is it possible to add other names
 * to each inventory item?" It is the memory the bill reader already learns into: a name typed
 * here is matched on the next bill, and a name a bill taught wrong can be taken off.
 */

/** The item another name already belongs to, when the server refused it for that. */
function heldBy(e: unknown): string | null {
  const body = (e as { body?: { held_by?: { name?: string } | null } })?.body;
  return body?.held_by?.name ?? null;
}

export function ItemOtherNames({ itemId, itemName, canManage }: { itemId: number; itemName: string; canManage: boolean }) {
  const [names, setNames] = useState<ItemOtherName[] | null>(null);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  /** A typed name another item has: asked about before it is moved. */
  const [taken, setTaken] = useState<{ text: string; by: string } | null>(null);

  const load = useCallback(async () => {
    try {
      setNames((await getItemOtherNames(itemId)).names);
    } catch (e) {
      setError((e as Error).message);
      setNames([]);
    }
  }, [itemId]);

  useEffect(() => { void load(); }, [load]);

  const add = async (value: string, move = false) => {
    const name = value.trim();
    if (!name) return;
    setBusy(true);
    setError('');
    try {
      setNames((await addItemOtherName(itemId, name, move)).names);
      setText('');
      setTaken(null);
    } catch (e) {
      const by = heldBy(e);
      if (by) setTaken({ text: name, by });
      else setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: number) => {
    setBusy(true);
    setError('');
    try {
      setNames((await removeItemOtherName(itemId, id)).names);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div data-testid="item-other-names" style={{ display: 'grid', gap: 8 }}>
      <div>
        <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--color-text)' }}>Other names</div>
        <p style={{ fontSize: 12, color: 'var(--color-text-secondary)', margin: '2px 0 0', lineHeight: 1.45 }}>
          What shops and bills call {itemName}: a local name, a shop's own name, a short form. A bill that uses one is matched to this item by itself.
        </p>
      </div>
      {names === null ? <Spinner /> : (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {names.length === 0 && <span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>None yet.</span>}
          {names.map((n) => (
            <span key={n.id} data-testid={`other-name-${n.id}`} title={n.source === 'learned' ? 'Learned from a bill' : 'Typed here'}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minHeight: 32, padding: '0 6px 0 10px', borderRadius: 999, fontSize: 13,
                background: 'var(--color-tone-brown-bg)', color: 'var(--color-tone-brown-text)', border: '1px solid var(--color-tone-brown-border)' }}>
              <span>{n.text}{n.unit ? ` · by the ${n.unit}` : ''}{n.source === 'learned' ? ' · from a bill' : ''}</span>
              {canManage && (
                <button type="button" aria-label={`Remove the name ${n.text}`} disabled={busy} onClick={() => void remove(n.id)}
                  style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 24, height: 24, border: 'none', borderRadius: 999, background: 'transparent', color: 'inherit', cursor: 'pointer' }}>
                  <X size={14} aria-hidden />
                </button>
              )}
            </span>
          ))}
        </div>
      )}
      {canManage && (
        <form onSubmit={(e) => { e.preventDefault(); void add(text); }} style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <input aria-label={`Another name for ${itemName}`} value={text} placeholder="Type a name, like Kundi Big" maxLength={255}
            onChange={(e) => { setText(e.target.value); setTaken(null); }}
            style={inputFont({ flex: '1 1 180px', minWidth: 0, padding: '8px 10px', border: '1.5px solid var(--color-border)', borderRadius: 8, fontFamily: 'inherit', background: 'var(--color-surface)', color: 'var(--color-text)' })} />
          <Btn small type="submit" variant="secondary" disabled={busy || text.trim() === ''}>Add name</Btn>
        </form>
      )}
      {taken && (
        <p className="po-note po-note--warn" data-testid="other-name-taken" style={{ margin: 0, fontSize: 13 }}>
          “{taken.text}” is already another name of {taken.by}. One name can mean one item only.{' '}
          <Btn small variant="secondary" disabled={busy} onClick={() => void add(taken.text, true)}>Move it to {itemName}</Btn>
        </p>
      )}
      {error && <ErrorMsg message={error} />}
    </div>
  );
}
