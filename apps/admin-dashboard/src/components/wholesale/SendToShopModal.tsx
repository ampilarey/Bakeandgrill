import { useEffect, useMemo, useRef, useState } from 'react';
import { Btn, ErrorMsg, Input, Modal, ModalActions } from '../SharedUI';
import {
  dispatchTradeDelivery,
  fetchAdminItems,
  fetchDeliveryNote,
  fetchTradeAccounts,
  fetchTradeExposure,
  previewTradePrice,
  type TradeAccount,
  type TradeDelivery,
  type TradeExposure,
} from '../../api';
import { inputFont } from '../../utils/cssVars';
import { mvr, openDeliveryNote } from './count';

/** A thing that can be sent: a dish, or one size of a dish (each size is its own product). */
type Sellable = { key: string; item_id: number; variant_id: number | null; name: string };
type Line = Sellable & { qty: string; price_laar: number | null };

/**
 * Send goods to a shop from Admin, on a phone or a computer: pick the shop, search the items (a
 * dish with sizes offers each size), type how many, and send. Stock leaves at once; the shop is
 * billed only for what a later count says it sold.
 */
export function SendToShopModal({ accountId, canOverride, onClose, onSent }: {
  accountId?: number;
  canOverride?: boolean;
  onClose: () => void;
  onSent?: (delivery: TradeDelivery) => void;
}) {
  const [accounts, setAccounts] = useState<TradeAccount[]>([]);
  const [shop, setShop] = useState<number | ''>(accountId ?? '');
  const [exposure, setExposure] = useState<TradeExposure | null>(null);
  const [q, setQ] = useState('');
  const [found, setFound] = useState<Sellable[]>([]);
  const [lines, setLines] = useState<Line[]>([]);
  const [driver, setDriver] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<TradeDelivery | null>(null);
  const ask = useRef(0);

  useEffect(() => {
    void fetchTradeAccounts({ active: true }).then((r) => setAccounts(r.data ?? [])).catch((e) => setError((e as Error).message));
  }, []);

  useEffect(() => {
    setExposure(null);
    if (!shop) return;
    void fetchTradeExposure(shop).then((r) => setExposure(r.exposure)).catch(() => undefined);
  }, [shop]);

  useEffect(() => {
    const words = q.trim();
    if (words.length < 2) { setFound([]); return; }
    const mine = ++ask.current;
    const t = setTimeout(() => {
      void fetchAdminItems({ search: words, per_page: 12 }).then((res) => {
        if (mine !== ask.current) return;
        setFound((res.data ?? []).flatMap((i): Sellable[] => {
          const sizes = (i.variants ?? []).filter((v) => v.is_active !== false && v.id != null);
          return sizes.length > 0
            ? sizes.map((v) => ({ key: `${i.id}:${v.id}`, item_id: i.id, variant_id: v.id ?? null, name: `${i.name} (${v.name})` }))
            : [{ key: `${i.id}:0`, item_id: i.id, variant_id: null, name: i.name }];
        }));
      }).catch(() => undefined);
    }, 250);
    return () => clearTimeout(t);
  }, [q]);

  const add = async (s: Sellable) => {
    if (!shop) { setError('Pick the shop first.'); return; }
    setError('');
    if (lines.some((l) => l.key === s.key)) { setQ(''); return; }
    try {
      const price = await previewTradePrice(shop, s.item_id, s.variant_id);
      setLines((p) => (p.some((l) => l.key === s.key) ? p : [...p, { ...s, qty: '', price_laar: price.found ? price.price_laar : null }]));
      setQ('');
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const total = useMemo(() => lines.reduce((sum, l) => sum + (l.price_laar ?? 0) * (Math.floor(Number(l.qty)) || 0), 0), [lines]);
  const ready = Boolean(shop) && lines.length > 0 && lines.every((l) => Math.floor(Number(l.qty)) >= 1 && l.price_laar != null);

  const send = async () => {
    if (!shop || !ready) return;
    setBusy(true);
    setError('');
    try {
      const res = await dispatchTradeDelivery({
        trade_account_id: shop,
        idempotency_key: `admin-dispatch-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        driver_name: driver.trim() || null,
        credit_override_reason: reason.trim() || null,
        lines: lines.map((l) => ({ item_id: l.item_id, variant_id: l.variant_id, qty: Math.floor(Number(l.qty)) })),
      });
      setSent(res.delivery);
      onSent?.(res.delivery);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (sent) {
    return (
      <Modal title="Sent" onClose={onClose} maxWidth={480}>
        <p style={{ margin: '0 0 12px', fontSize: 14, lineHeight: 1.5 }}>
          {sent.delivery_number} to {sent.shop_name ?? 'the shop'}, {mvr(sent.stamped_value_laar)} at their prices.
          The stock has left your shelf.{' '}
          {accounts.find((a) => a.id === shop)?.settlement_mode === 'firm_sale'
            ? 'It is theirs now and has been billed in full.'
            : 'They pay for what a count says sold.'}
        </p>
        {error && <ErrorMsg message={error} />}
        <ModalActions>
          <Btn variant="secondary" onClick={() => void openDeliveryNote(sent.id, fetchDeliveryNote).catch((e) => setError((e as Error).message))}>Delivery note (PDF)</Btn>
          <Btn onClick={onClose}>Done</Btn>
        </ModalActions>
      </Modal>
    );
  }

  return (
    <Modal title="Send to a shop" onClose={onClose} maxWidth={560}>
      <div style={{ display: 'grid', gap: 12 }}>
        <label>
          <span style={lab}>Shop</span>
          <select aria-label="Shop" value={shop} onChange={(e) => { setShop(e.target.value ? Number(e.target.value) : ''); setLines([]); }} style={inputFont(box)}>
            <option value="">Pick a shop…</option>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.shop_name}</option>)}
          </select>
        </label>
        {exposure && (
          <div style={{ fontSize: 13, color: 'var(--color-text-secondary)', lineHeight: 1.5 }}>
            Owes {exposure.balance_owed_mvr} · has {exposure.holding_unbilled_mvr} of ours · limit {exposure.credit_limit_mvr}
            {!exposure.credit_enabled && <div style={{ color: 'var(--color-danger)' }}>Credit is off for this shop: turn it on under Customers before sending.</div>}
          </div>
        )}
        <div>
          <Input label="Add an item" value={q} onChange={setQ} placeholder="Search the menu…" />
          {found.length > 0 && (
            <div style={{ display: 'grid', gap: 6, marginTop: 6 }}>
              {found.map((s) => (
                <button key={s.key} type="button" onClick={() => void add(s)} style={pick}>{s.name}</button>
              ))}
            </div>
          )}
        </div>
        {lines.map((l) => (
          <div key={l.key} style={row}>
            <div style={{ flex: '1 1 160px', minWidth: 0 }}>
              <div style={{ fontWeight: 600, fontSize: 14 }}>{l.name}</div>
              <div style={{ fontSize: 12, color: l.price_laar == null ? 'var(--color-danger)' : 'var(--color-text-muted)' }}>
                {l.price_laar == null ? 'No shop price: set one on the shop\'s price list' : `${mvr(l.price_laar)} each to us`}
              </div>
            </div>
            <input
              type="number"
              inputMode="numeric"
              min={1}
              placeholder="How many"
              aria-label={`How many ${l.name}`}
              value={l.qty}
              onChange={(e) => setLines((p) => p.map((x) => (x.key === l.key ? { ...x, qty: e.target.value } : x)))}
              style={inputFont({ ...box, width: 110 })}
            />
            <Btn small variant="danger-outline" onClick={() => setLines((p) => p.filter((x) => x.key !== l.key))}>Remove</Btn>
          </div>
        ))}
        <Input label="Brought by (optional)" value={driver} onChange={setDriver} />
        {canOverride && (
          <Input label="Reason to go over the credit limit (owner only, leave empty unless needed)" value={reason} onChange={setReason} />
        )}
        {lines.length > 0 && <div style={{ fontWeight: 700, fontSize: 15 }}>Total at their prices: {mvr(total)}</div>}
        {error && <ErrorMsg message={error} />}
      </div>
      <ModalActions>
        <Btn variant="secondary" onClick={onClose}>Cancel</Btn>
        <Btn onClick={() => void send()} disabled={busy || !ready}>{busy ? 'Sending…' : 'Send'}</Btn>
      </ModalActions>
    </Modal>
  );
}

const lab: React.CSSProperties = { display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--color-text-secondary)', marginBottom: 6 };
const box: React.CSSProperties = {
  width: '100%', minHeight: 44, borderRadius: 8, border: '1px solid var(--color-border)', padding: '0 10px',
  fontSize: 16, background: 'var(--color-surface)', color: 'var(--color-text)', boxSizing: 'border-box',
};
const pick: React.CSSProperties = {
  minHeight: 40, textAlign: 'left', borderRadius: 8, border: '1px solid var(--color-border)', background: 'var(--color-surface)',
  color: 'var(--color-text)', padding: '0 12px', fontSize: 14, cursor: 'pointer', fontFamily: 'inherit',
};
const row: React.CSSProperties = {
  display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: 10, borderRadius: 12,
  border: '1px solid var(--color-border)', background: 'var(--color-bg)',
};
