import { useEffect, useState } from 'react';
import {
  posFetchDispatchedDeliveries,
  posFetchTradeDelivery,
  posReconcileTradeDelivery,
  type PosTradeDelivery,
} from '../api/trade';

/**
 * A count at a visit (wholesale audit, 2026-11-30). Each item is split four ways: sold, still on
 * the shop's shelf, back good, back spoiled. The boxes start empty, never "all sold"; what is
 * left over is not accounted for. What stays is carried to the next count.
 */
export type CountLine = {
  line_id: number;
  item_name: string;
  qty_sent: number;
  sold: string;
  still: string;
  good: string;
  spoiled: string;
};

const n = (v: string) => Math.max(0, Math.floor(Number(v) || 0));

export function countOf(line: CountLine) {
  const sold = n(line.sold);
  const still = n(line.still);
  const good = n(line.good);
  const spoiled = n(line.spoiled);
  const left = line.qty_sent - sold - still - good - spoiled;
  const touched = [line.sold, line.still, line.good, line.spoiled].some((v) => v.trim() !== '');
  return { sold, still, good, spoiled, left, touched, over: left < 0 };
}

export function countPayload(deliveryId: number, lines: CountLine[]) {
  return lines.map((l) => {
    const c = countOf(l);
    return {
      line_id: l.line_id,
      reported_sold_qty: c.sold,
      counted_return_qty: c.good + c.spoiled,
      qty_missing: Math.max(0, c.left),
      still_there_qty: c.still,
      returned_good_qty: c.good,
      returned_waste_qty: c.spoiled,
      return_condition: c.spoiled > 0 ? 'damaged' : c.good > 0 ? 'good' : null,
      return_idempotency_key: `pos-rec-${deliveryId}-${l.line_id}-${Date.now()}`,
    };
  });
}

const FIELDS: Array<{ key: 'sold' | 'still' | 'good' | 'spoiled'; label: string }> = [
  { key: 'sold', label: 'Sold' },
  { key: 'still', label: 'Still there' },
  { key: 'good', label: 'Back, good' },
  { key: 'spoiled', label: 'Back, spoiled' },
];

type Props = { onClose: () => void };

export function WholesaleReconcilePanel({ onClose }: Props) {
  const [list, setList] = useState<PosTradeDelivery[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [lines, setLines] = useState<CountLine[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [doneMsg, setDoneMsg] = useState('');

  useEffect(() => {
    void posFetchDispatchedDeliveries()
      .then((r) => setList(r.data ?? []))
      .catch((e) => setError((e as Error).message));
  }, []);

  const openDelivery = async (id: number) => {
    setError('');
    setDoneMsg('');
    setSelectedId(id);
    try {
      const res = await posFetchTradeDelivery(id);
      setLines((res.delivery.lines ?? []).map((l) => ({
        line_id: l.id,
        item_name: (l.item_name ?? `Item ${l.item_id}`) + (l.variant_name ? ` (${l.variant_name})` : ''),
        qty_sent: l.qty_sent,
        sold: '',
        still: '',
        good: '',
        spoiled: '',
      })));
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const set = (id: number, patch: Partial<CountLine>) =>
    setLines((p) => p.map((l) => (l.line_id === id ? { ...l, ...patch } : l)));

  const counts = lines.map(countOf);
  const ready = lines.length > 0 && counts.every((c) => c.touched && !c.over);
  const staying = counts.reduce((sum, c) => sum + c.still, 0);

  const confirm = async () => {
    if (!selectedId || !ready) return;
    setBusy(true);
    setError('');
    try {
      const res = await posReconcileTradeDelivery(selectedId, countPayload(selectedId, lines));
      setDoneMsg(
        `${res.delivery.delivery_number} counted.`
        + (staying > 0 ? ` ${staying} still at the shop, to count next visit.` : '')
        + (res.delivery.has_mismatch ? ' Some pieces were not accounted for: the owner is told.' : ''),
      );
      setSelectedId(null);
      setLines([]);
      const refreshed = await posFetchDispatchedDeliveries();
      setList(refreshed.data ?? []);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={shell}>
      <header style={header}>
        <button type="button" onClick={onClose} style={backBtn}>← Back</button>
        <h1 style={title}>{selectedId ? 'Count at the shop' : 'Count a shop'}</h1>
      </header>

      {error && <div style={errBox}>{error}</div>}
      {doneMsg && <div style={okBox}>{doneMsg}</div>}

      {!selectedId && (
        <div style={{ display: 'grid', gap: 8 }}>
          {list.length === 0 ? (
            <div style={{ opacity: 0.7, padding: 20 }}>Nothing is waiting to be counted.</div>
          ) : list.map((d) => (
            <button key={d.id} type="button" style={itemBtn} onClick={() => void openDelivery(d.id)}>
              <div style={{ fontWeight: 700 }}>{d.shop_name}</div>
              <div style={{ fontSize: 13, opacity: 0.75 }}>
                {d.delivery_number}{d.carried_from_id ? ' · left there after the last count' : ''}
              </div>
            </button>
          ))}
        </div>
      )}

      {selectedId && lines.map((line, i) => {
        const c = counts[i];
        return (
          <div key={line.line_id} style={card} data-testid={`count-line-${line.line_id}`}>
            <div style={{ fontWeight: 700 }}>{line.item_name}</div>
            <div style={{ fontSize: 13, opacity: 0.75, marginBottom: 4 }}>{line.qty_sent} at the shop</div>
            <div style={grid}>
              {FIELDS.map((f) => (
                <label key={f.key} style={{ display: 'block' }}>
                  <span style={label}>{f.label}</span>
                  <input
                    type="number"
                    inputMode="numeric"
                    min={0}
                    aria-label={`${f.label}: ${line.item_name}`}
                    value={line[f.key]}
                    onChange={(e) => set(line.line_id, { [f.key]: e.target.value })}
                    style={control}
                  />
                </label>
              ))}
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
              <button type="button" style={quickBtn} onClick={() => set(line.line_id, { sold: String(line.qty_sent), still: '0', good: '0', spoiled: '0' })}>All sold</button>
              <button type="button" style={quickBtn} onClick={() => set(line.line_id, { sold: '0', still: String(line.qty_sent), good: '0', spoiled: '0' })}>None sold, all still there</button>
              {c.touched && c.left > 0 && (
                <button type="button" style={quickBtn} onClick={() => set(line.line_id, { still: String(c.still + c.left) })}>The other {c.left} are still there</button>
              )}
            </div>
            <div style={{ marginTop: 8, fontSize: 13, fontWeight: 600, color: c.over || (c.touched && c.left > 0) ? '#991b1b' : '#065f46' }}>
              {!c.touched
                ? ''
                : c.over
                  ? `That is ${-c.left} more than the ${line.qty_sent} at the shop.`
                  : c.left > 0
                    ? `${c.left} not accounted for: counted as not returned.`
                    : 'Adds up.'}
            </div>
          </div>
        );
      })}

      {selectedId && (
        <div style={footer}>
          <button type="button" style={backBtn} onClick={() => { setSelectedId(null); setLines([]); }}>Cancel</button>
          <button type="button" disabled={busy || !ready} onClick={() => void confirm()} style={{ ...primaryBtn, opacity: busy || !ready ? 0.5 : 1 }}>
            {busy ? 'Saving…' : 'Save the count'}
          </button>
        </div>
      )}
    </div>
  );
}

const grid: React.CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 130px), 1fr))', gap: 8 };
const quickBtn: React.CSSProperties = {
  minHeight: 36, borderRadius: 10, border: '1px solid #d6cfc4', background: '#fff',
  padding: '0 12px', fontSize: 13, fontWeight: 600, cursor: 'pointer',
};
const shell: React.CSSProperties = {
  padding: 16, maxWidth: 720, margin: '0 auto', minHeight: '100%',
  background: '#f7f3ee', color: '#1c1408',
};
const header: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16 };
const backBtn: React.CSSProperties = {
  minHeight: 44, minWidth: 44, borderRadius: 10, border: '1px solid #d6cfc4',
  background: '#fff', fontWeight: 600, cursor: 'pointer', padding: '0 12px',
};
const title: React.CSSProperties = { margin: 0, fontSize: 20, fontWeight: 700 };
const label: React.CSSProperties = { display: 'block', marginTop: 10, marginBottom: 6, fontSize: 12, fontWeight: 700, opacity: 0.7 };
const control: React.CSSProperties = {
  width: '100%', minHeight: 44, borderRadius: 10, border: '1px solid #d6cfc4',
  padding: '0 12px', fontSize: 16, background: '#fff', boxSizing: 'border-box',
};
const itemBtn: React.CSSProperties = {
  width: '100%', minHeight: 56, textAlign: 'left',
  borderRadius: 12, border: '1px solid #e8e0d8', background: '#fff',
  padding: '10px 14px', cursor: 'pointer',
};
const card: React.CSSProperties = {
  marginBottom: 12, padding: 14, borderRadius: 14, background: '#fff', border: '1px solid #e8e0d8',
};
const footer: React.CSSProperties = {
  marginTop: 16, display: 'flex', justifyContent: 'space-between', gap: 12,
};
const primaryBtn: React.CSSProperties = {
  minHeight: 48, padding: '0 20px', borderRadius: 12, border: 'none',
  background: '#b74b0c', color: '#fff', fontWeight: 700, fontSize: 15, cursor: 'pointer',
};
const errBox: React.CSSProperties = {
  padding: 12, borderRadius: 10, background: '#fef2f2', color: '#991b1b', marginBottom: 10, fontSize: 13,
};
const okBox: React.CSSProperties = {
  padding: 12, borderRadius: 10, background: '#ecfdf5', color: '#065f46', marginBottom: 10, fontSize: 13,
};
