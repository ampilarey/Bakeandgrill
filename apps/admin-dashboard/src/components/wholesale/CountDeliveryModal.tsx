import { useEffect, useState } from 'react';
import { Btn, ErrorMsg, Modal, ModalActions, Spinner } from '../SharedUI';
import { fetchTradeDelivery, reconcileTradeDelivery, type TradeDelivery } from '../../api';
import { inputFont } from '../../utils/cssVars';
import { countOf, countPayload, type CountLine } from './count';

const FIELDS: Array<{ key: 'sold' | 'still' | 'good' | 'spoiled'; label: string }> = [
  { key: 'sold', label: 'Sold' },
  { key: 'still', label: 'Still there' },
  { key: 'good', label: 'Back, good' },
  { key: 'spoiled', label: 'Back, spoiled' },
];

/**
 * Count one delivery at the shop: for each item, how many sold, how many are still on the shelf,
 * how many came back good and how many spoiled. Nothing is filled in for you.
 */
export function CountDeliveryModal({ deliveryId, onClose, onDone }: {
  deliveryId: number;
  onClose: () => void;
  onDone: (delivery: TradeDelivery, stillThere: number) => void;
}) {
  const [delivery, setDelivery] = useState<TradeDelivery | null>(null);
  const [lines, setLines] = useState<CountLine[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let off = false;
    void fetchTradeDelivery(deliveryId)
      .then((res) => {
        if (off) return;
        setDelivery(res.delivery);
        setLines((res.delivery.lines ?? []).map((l) => ({
          line_id: l.id,
          item_name: (l.item_name ?? 'Item') + (l.variant_name ? ` (${l.variant_name})` : ''),
          qty_sent: l.qty_sent,
          sold: '', still: '', good: '', spoiled: '',
        })));
      })
      .catch((e) => { if (!off) setError((e as Error).message); });
    return () => { off = true; };
  }, [deliveryId]);

  const set = (id: number, patch: Partial<CountLine>) =>
    setLines((p) => p.map((l) => (l.line_id === id ? { ...l, ...patch } : l)));

  const counts = lines.map(countOf);
  const ready = lines.length > 0 && counts.every((c) => c.touched && !c.over);
  const staying = counts.reduce((sum, c) => sum + c.still, 0);

  const save = async () => {
    if (!ready) return;
    setBusy(true);
    setError('');
    try {
      const res = await reconcileTradeDelivery(deliveryId, countPayload(deliveryId, lines));
      onDone(res.delivery, staying);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={delivery ? `Count at ${delivery.shop_name ?? 'the shop'}` : 'Count at the shop'} onClose={onClose} maxWidth={560}>
      {!delivery && !error && <Spinner />}
      {delivery && (
        <p style={{ margin: '0 0 12px', fontSize: 13, color: 'var(--color-text-secondary)', lineHeight: 1.5 }}>
          {delivery.delivery_number}. For each item type what sold, what is still on the shelf and what you took back.
          What stays is counted again at the next visit; only what sold is billed.
        </p>
      )}
      <div style={{ display: 'grid', gap: 12 }}>
        {lines.map((line, i) => {
          const c = counts[i];
          const bad = c.over || (c.touched && c.left > 0);
          return (
            <div key={line.line_id} data-testid={`count-line-${line.line_id}`} style={card}>
              <div style={{ fontWeight: 700, fontSize: 14 }}>{line.item_name}</div>
              <div style={{ fontSize: 12, color: 'var(--color-text-muted)', marginBottom: 8 }}>{line.qty_sent} at the shop</div>
              <div style={grid}>
                {FIELDS.map((f) => (
                  <label key={f.key} style={{ display: 'block' }}>
                    <span style={lab}>{f.label}</span>
                    <input
                      type="number"
                      inputMode="numeric"
                      min={0}
                      aria-label={`${f.label}: ${line.item_name}`}
                      value={line[f.key]}
                      onChange={(e) => set(line.line_id, { [f.key]: e.target.value })}
                      style={inputFont(box)}
                    />
                  </label>
                ))}
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
                <Btn small variant="secondary" onClick={() => set(line.line_id, { sold: String(line.qty_sent), still: '0', good: '0', spoiled: '0' })}>All sold</Btn>
                <Btn small variant="secondary" onClick={() => set(line.line_id, { sold: '0', still: String(line.qty_sent), good: '0', spoiled: '0' })}>None sold, all still there</Btn>
                {c.touched && c.left > 0 && (
                  <Btn small variant="secondary" onClick={() => set(line.line_id, { still: String(c.still + c.left) })}>The other {c.left} are still there</Btn>
                )}
              </div>
              {c.touched && (
                <div style={{ marginTop: 8, fontSize: 13, fontWeight: 600, color: bad ? 'var(--color-danger)' : 'var(--color-success)' }}>
                  {c.over
                    ? `That is ${-c.left} more than the ${line.qty_sent} at the shop.`
                    : c.left > 0
                      ? `${c.left} not accounted for: counted as not returned.`
                      : 'Adds up.'}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {error && <div style={{ marginTop: 12 }}><ErrorMsg message={error} /></div>}
      <ModalActions>
        <Btn variant="secondary" onClick={onClose}>Cancel</Btn>
        <Btn onClick={() => void save()} disabled={busy || !ready}>{busy ? 'Saving…' : 'Save the count'}</Btn>
      </ModalActions>
    </Modal>
  );
}

const card: React.CSSProperties = { padding: 12, borderRadius: 12, border: '1px solid var(--color-border)', background: 'var(--color-bg)' };
const grid: React.CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 110px), 1fr))', gap: 8 };
const lab: React.CSSProperties = { display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--color-text-secondary)', marginBottom: 4 };
const box: React.CSSProperties = {
  width: '100%', minHeight: 44, borderRadius: 8, border: '1px solid var(--color-border)', padding: '0 10px',
  fontSize: 16, background: 'var(--color-surface)', color: 'var(--color-text)', boxSizing: 'border-box',
};
