import { useEffect, useMemo, useState } from 'react';
import { Badge, Btn, ConfirmDialog, EmptyState, ErrorMsg, Input, Modal, ModalActions, Spinner, TabScrollRow, useConfirmDialog } from '../SharedUI';
import {
  createTradePrice,
  deleteTradePrice,
  fetchResolvedTradePrices,
  type ResolvedTradePriceRow,
} from '../../api';
import { inputFont } from '../../utils/cssVars';
import { mvr } from './count';

/**
 * Rates by item (owner, 2026-11-30: "Can u enhance this page. Search option. Category ect"): every
 * dish and every size the shop can be sent, found by name and section and narrowed to what is set,
 * what follows the shop's usual rate and what has no price; Set or Change on each row.
 */
type Show = 'all' | 'own' | 'usual' | 'none';
type Kind = 'rate' | 'amount' | 'price';

const SHOWS: Array<{ key: Show; label: string }> = [
  { key: 'all', label: 'All' },
  { key: 'own', label: 'Set for this shop' },
  { key: 'usual', label: 'Usual rate' },
  { key: 'none', label: 'No price' },
];
const PAGE = 40;

export const rowKey = (r: ResolvedTradePriceRow) => `${r.item_id}:${r.variant_id ?? 0}`;
export const rowName = (r: ResolvedTradePriceRow) => r.item_name + (r.variant_name ? ` (${r.variant_name})` : '');

export function showOf(r: ResolvedTradePriceRow): Show {
  if (!r.found) return 'none';
  return r.source === 'account_list' ? 'own' : 'usual';
}

/** What the shop keeps on a row: its rate, or the gap between the selling price and what it pays. */
export function keeps(r: ResolvedTradePriceRow): string {
  if (!r.found) return '—';
  if (r.commission_laar != null) return `MVR ${(r.commission_laar / 100).toFixed(2)} each`;
  if (r.commission_percent != null) return `${r.commission_percent}%`;
  if (r.retail_laar && r.price_laar != null && r.retail_laar > 0) {
    const gap = r.retail_laar - r.price_laar;
    return `MVR ${(gap / 100).toFixed(2)} (${Math.round((gap / r.retail_laar) * 100)}%)`;
  }
  return '—';
}

function fromWords(r: ResolvedTradePriceRow): { label: string; color: string } {
  if (!r.found) return { label: 'No price', color: 'red' };
  if (r.source === 'account_list') return { label: r.from_dish_entry ? 'Set on the dish' : 'Set for this shop', color: 'green' };
  if (r.source === 'item_wholesale') return { label: 'Wholesale price', color: 'orange' };
  return { label: 'Usual rate', color: 'brown' };
}

export function ItemRates({ accountId, canManage, usualPercent }: {
  accountId: number;
  canManage: boolean;
  /** The shop's usual commission, for the hint over rows with no price. */
  usualPercent: number | null;
}) {
  const [rows, setRows] = useState<ResolvedTradePriceRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');
  const [category, setCategory] = useState('');
  const [show, setShow] = useState<Show>('all');
  const [limit, setLimit] = useState(PAGE);
  const [editing, setEditing] = useState<ResolvedTradePriceRow | null>(null);
  const { state: dlg, ask, close } = useConfirmDialog();

  const load = () => fetchResolvedTradePrices(accountId)
    .then((r) => setRows(r.data ?? []))
    .catch((e) => setError((e as Error).message))
    .finally(() => setLoading(false));
  useEffect(() => { void load(); }, [accountId]);
  useEffect(() => { setLimit(PAGE); }, [q, category, show]);

  const categories = useMemo(() => {
    const seen = new Map<string, string>();
    for (const r of rows) if (r.category_id != null && r.category_name) seen.set(String(r.category_id), r.category_name);
    return [...seen.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [rows]);

  const inCategory = useMemo(() => {
    const words = q.trim().toLowerCase();
    return rows.filter((r) =>
      (category === '' || String(r.category_id) === category)
      && (words === '' || `${rowName(r)} ${r.sku ?? ''} ${r.category_name ?? ''}`.toLowerCase().includes(words)));
  }, [rows, q, category]);

  const counts = useMemo(() => {
    const c: Record<Show, number> = { all: inCategory.length, own: 0, usual: 0, none: 0 };
    for (const r of inCategory) c[showOf(r)] += 1;
    return c;
  }, [inCategory]);
  const shown = show === 'all' ? inCategory : inCategory.filter((r) => showOf(r) === show);

  const clear = (r: ResolvedTradePriceRow) => ask({
    message: `Clear what is set for ${rowName(r)}? It goes back to ${r.variant_id && rows.some((x) => x.item_id === r.item_id && x.from_dish_entry) ? 'the dish\'s rate' : 'the wholesale price or the shop\'s usual commission'}.`,
    confirmLabel: 'Clear',
    danger: true,
    onConfirm: async () => {
      setError('');
      try {
        if (r.entry_id) await deleteTradePrice(accountId, r.entry_id);
        await load();
      } catch (e) {
        setError((e as Error).message);
      }
    },
  });

  return (
    <section data-testid="item-rates">
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'baseline', justifyContent: 'space-between', marginBottom: 6 }}>
        <h2 style={{ fontSize: 16, fontWeight: 700, margin: 0 }}>Rates by item</h2>
        <span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>{rows.length} dishes and sizes</span>
      </div>
      <p style={{ margin: '0 0 12px', fontSize: 13, color: 'var(--color-text-secondary)', lineHeight: 1.5 }}>
        What this shop pays you for each one. Tap Set to give a dish or a size its own commission, amount or price;
        anything not set uses the shop&apos;s usual commission.
      </p>

      <div style={toolbar}>
        <Input value={q} onChange={setQ} placeholder="Search a dish, size or code" aria-label="Search rates" style={{ flex: '1 1 200px' }} />
        <select aria-label="Section" value={category} onChange={(e) => setCategory(e.target.value)} style={inputFont(select)}>
          <option value="">Every section</option>
          {categories.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
      </div>
      <TabScrollRow style={{ gap: 8, marginBottom: 12 }}>
        {SHOWS.map((s) => (
          <Btn key={s.key} small variant={show === s.key ? 'primary' : 'secondary'} aria-pressed={show === s.key} onClick={() => setShow(s.key)}>
            {s.label} · {counts[s.key]}
          </Btn>
        ))}
      </TabScrollRow>

      {show === 'none' && counts.none > 0 && (
        <p style={hint}>
          {usualPercent == null || usualPercent === 0
            ? 'These have no wholesale price and the shop has no usual commission. Type the usual commission in Shop details above to price them all at once, or set each one here.'
            : 'These have no selling price to take the commission from. Set a fixed price for each.'}
        </p>
      )}
      {error && <ErrorMsg message={error} />}

      {loading ? <Spinner /> : shown.length === 0 ? (
        <EmptyState>{rows.length === 0 ? 'No dishes on the menu yet.' : 'Nothing matches. Try another word or section.'}</EmptyState>
      ) : (
        <ul style={list}>
          {shown.slice(0, limit).map((r) => {
            const from = fromWords(r);
            return (
              <li key={rowKey(r)} data-testid={`rate-${rowKey(r)}`} style={item}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 700, fontSize: 14, overflowWrap: 'anywhere' }}>{rowName(r)}</div>
                  <div style={{ fontSize: 12, color: 'var(--color-text-muted)', marginTop: 2 }}>
                    {r.category_name ?? 'No section'}
                    {r.retail_laar != null ? ` · sells at ${mvr(r.retail_laar)}` : ''}
                  </div>
                </div>
                <div style={figs}>
                  <div>
                    <div style={figLabel}>Pays you</div>
                    <div style={{ fontWeight: 700, color: r.found ? 'var(--color-text)' : 'var(--color-danger)', whiteSpace: 'nowrap' }}>
                      {r.found ? mvr(r.price_laar) : 'No price'}
                    </div>
                  </div>
                  <div>
                    <div style={figLabel}>Keeps</div>
                    <div style={{ whiteSpace: 'nowrap' }}>{keeps(r)}</div>
                  </div>
                  <div style={{ alignSelf: 'center' }}><Badge color={from.color}>{from.label}</Badge></div>
                </div>
                {canManage && (
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <Btn small variant={r.entry_id ? 'secondary' : 'primary'} onClick={() => setEditing(r)}>{r.entry_id ? 'Change' : 'Set'}</Btn>
                    {r.entry_id != null && <Btn small variant="danger-outline" onClick={() => clear(r)}>Clear</Btn>}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {shown.length > limit && (
        <div style={{ marginTop: 12 }}>
          <Btn variant="secondary" onClick={() => setLimit((n) => n + PAGE)}>Show more · {shown.length - limit} left</Btn>
        </div>
      )}

      {editing && (
        <RateModal
          accountId={accountId}
          row={editing}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); void load(); }}
        />
      )}
      <ConfirmDialog state={dlg} close={close} />
    </section>
  );
}

function RateModal({ accountId, row, onClose, onSaved }: {
  accountId: number;
  row: ResolvedTradePriceRow;
  onClose: () => void;
  onSaved: () => void;
}) {
  const e = row.entry;
  const [kind, setKind] = useState<Kind>(e?.commission_laar != null ? 'amount' : e && e.commission_bp == null ? 'price' : 'rate');
  const [pct, setPct] = useState(e?.commission_bp != null ? String(e.commission_bp / 100) : '');
  const [keep, setKeep] = useState(e?.commission_laar != null ? (e.commission_laar / 100).toFixed(2) : '');
  const [price, setPrice] = useState(e && e.commission_bp == null && e.commission_laar == null ? (e.price_laar / 100).toFixed(2) : '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const sells = row.retail_laar != null ? row.retail_laar / 100 : null;

  const preview = (() => {
    if (sells == null) return null;
    if (kind === 'rate' && pct.trim() !== '' && Number.isFinite(Number(pct))) {
      const k = sells * Number(pct) / 100;
      return `Sells for MVR ${sells.toFixed(2)}: the shop keeps MVR ${k.toFixed(2)} and pays you MVR ${(sells - k).toFixed(2)}.`;
    }
    if (kind === 'amount' && keep.trim() !== '' && Number.isFinite(Number(keep))) {
      return `Sells for MVR ${sells.toFixed(2)}: the shop keeps MVR ${Number(keep).toFixed(2)} and pays you MVR ${Math.max(0, sells - Number(keep)).toFixed(2)}.`;
    }
    if (kind === 'price' && price.trim() !== '' && Number.isFinite(Number(price))) {
      return `Sells for MVR ${sells.toFixed(2)}: the shop pays you MVR ${Number(price).toFixed(2)} and keeps MVR ${Math.max(0, sells - Number(price)).toFixed(2)}.`;
    }
    return null;
  })();

  const save = async () => {
    const n = Number(kind === 'rate' ? pct : kind === 'amount' ? keep : price);
    const typed = (kind === 'rate' ? pct : kind === 'amount' ? keep : price).trim();
    if (typed === '' || !Number.isFinite(n) || n < 0 || (kind === 'rate' && n > 100)) {
      setError(kind === 'rate' ? 'Type the commission as a percentage, 0 to 100.' : 'Type an amount in MVR.');
      return;
    }
    if (kind === 'amount' && sells != null && n > sells) {
      setError('The shop cannot keep more than it sells for.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const base = { item_id: row.item_id, variant_id: row.variant_id ?? null };
      await createTradePrice(accountId, kind === 'rate'
        ? { ...base, commission_bp: Math.round(n * 100) }
        : kind === 'amount'
          ? { ...base, commission_laar: Math.round(n * 100) }
          : { ...base, price_laar: Math.round(n * 100) });
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={`Rate for ${rowName(row)}`} onClose={onClose} maxWidth={480}>
      <p style={{ margin: '0 0 12px', fontSize: 13, color: 'var(--color-text-secondary)', lineHeight: 1.5 }}>
        For this shop only{row.variant_id ? ', and this size only' : ''}.
        {sells != null ? ` It sells for MVR ${sells.toFixed(2)}.` : ''}
      </p>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
        {([['rate', 'A commission (%)'], ['amount', 'An amount each (MVR)'], ['price', 'A fixed price']] as const).map(([k, label]) => (
          <Btn key={k} small variant={kind === k ? 'primary' : 'secondary'} aria-pressed={kind === k} onClick={() => setKind(k)}>{label}</Btn>
        ))}
      </div>
      {kind === 'rate' && <Input label="Commission the shop keeps (%)" type="number" min={0} max={100} step={0.5} value={pct} onChange={setPct} placeholder="e.g. 20" />}
      {kind === 'amount' && <Input label="What the shop keeps on each one (MVR)" type="number" min={0} step={0.01} value={keep} onChange={setKeep} placeholder="e.g. 5" />}
      {kind === 'price' && <Input label="What the shop pays you for one (MVR)" type="number" min={0} step={0.01} value={price} onChange={setPrice} placeholder="0.00" />}
      <p style={{ margin: '8px 0 0', fontSize: 12, color: 'var(--color-text-muted)', lineHeight: 1.5 }}>
        {preview ?? (kind === 'price' ? 'Stays the same when the selling price changes.' : 'Worked out from the selling price, so it follows a price change.')}
      </p>
      {error && <div style={{ marginTop: 10 }}><ErrorMsg message={error} /></div>}
      <ModalActions>
        <Btn variant="secondary" onClick={onClose}>Cancel</Btn>
        <Btn onClick={() => void save()} disabled={busy}>{busy ? 'Saving…' : 'Save'}</Btn>
      </ModalActions>
    </Modal>
  );
}

const toolbar: React.CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 10 };
const select: React.CSSProperties = {
  flex: '1 1 180px', minHeight: 44, padding: '0 10px', borderRadius: 8, fontSize: 16,
  border: '1px solid var(--color-border)', background: 'var(--color-surface)', color: 'var(--color-text)',
};
const list: React.CSSProperties = { listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 8 };
const item: React.CSSProperties = {
  display: 'grid', gap: 10, padding: 12, borderRadius: 12,
  border: '1px solid var(--color-border)', background: 'var(--color-surface)',
};
const figs: React.CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: '8px 20px', fontSize: 14 };
const figLabel: React.CSSProperties = { fontSize: 11, fontWeight: 600, color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' };
const hint: React.CSSProperties = {
  margin: '0 0 12px', padding: 10, borderRadius: 10, fontSize: 13, lineHeight: 1.5,
  background: 'var(--color-tone-rust-bg)', color: 'var(--color-tone-rust-text)', border: '1px solid var(--color-tone-rust-border)',
};
