import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { usePageTitle } from '../hooks/usePageTitle';
import { Badge, Btn, EmptyState, ErrorMsg, PageHeader, PageShell, Spinner } from '../components/SharedUI';
import { useCurrentUserPermissions } from '../hooks/usePermissions';
import { fetchShopHoldings, type ShopHolding } from '../api';
import { CountDeliveryModal } from '../components/wholesale/CountDeliveryModal';
import { SendToShopModal } from '../components/wholesale/SendToShopModal';
import { mvr } from '../components/wholesale/count';

/**
 * With each shop now (wholesale audit, 2026-11-30): for every shop, what is on its shelf, what it
 * sold and has not been billed for, and what it owes, with Send and Count beside it.
 */
export default function WholesaleWithShopsPage() {
  usePageTitle('With shops');
  const { can, user } = useCurrentUserPermissions();
  const isOwner = (user as { role?: string } | null)?.role === 'owner';
  const [shops, setShops] = useState<ShopHolding[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [sendTo, setSendTo] = useState<number | 'any' | null>(null);
  const [countId, setCountId] = useState<number | null>(null);
  const [showQuiet, setShowQuiet] = useState(false);

  const load = () => {
    setError('');
    return fetchShopHoldings()
      .then((res) => setShops(res.shops ?? []))
      .catch((e) => setError((e as Error).message))
      .finally(() => setLoading(false));
  };
  useEffect(() => { void load(); }, []);

  const busy = (s: ShopHolding) => s.pieces > 0 || s.sold_unbilled_laar > 0 || s.owed_laar > 0;
  const shown = useMemo(() => shops.filter((s) => s.is_active && (showQuiet || busy(s))), [shops, showQuiet]);
  const quiet = shops.filter((s) => s.is_active && !busy(s)).length;
  const totals = useMemo(() => ({
    atShop: shops.reduce((n, s) => n + s.at_shop_laar, 0),
    sold: shops.reduce((n, s) => n + s.sold_unbilled_laar, 0),
    owed: shops.reduce((n, s) => n + s.owed_laar, 0),
  }), [shops]);

  return (
    <PageShell>
      <PageHeader
        section="Manage"
        title="With each shop now"
        subtitle="What is on each shop's shelf, what sold and is not billed yet, and what they owe"
        action={can('trade.dispatch') ? <Btn onClick={() => setSendTo('any')}>Send to a shop</Btn> : undefined}
      />
      {error && <ErrorMsg message={error} />}
      {notice && <div role="status" style={ok}>{notice}</div>}

      <div style={tiles}>
        <Tile label="On shops' shelves" value={mvr(totals.atShop)} note="Ours until it sells" />
        <Tile label="Sold, not billed yet" value={mvr(totals.sold)} note="Bill it under Invoicing" />
        <Tile label="Owed to us" value={mvr(totals.owed)} note="Billed and not paid" />
      </div>

      {loading ? <Spinner /> : shown.length === 0 ? (
        <EmptyState>Nothing is with any shop right now.</EmptyState>
      ) : (
        <div style={{ display: 'grid', gap: 12 }}>
          {shown.map((s) => (
            <section key={s.trade_account_id} data-testid={`shop-${s.trade_account_id}`} style={card}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'baseline', justifyContent: 'space-between' }}>
                <Link to={`/wholesale/${s.trade_account_id}`} style={{ fontWeight: 700, fontSize: 16, color: 'var(--color-primary)', textDecoration: 'none' }}>{s.shop_name}</Link>
                <span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                  {s.settlement_mode === 'firm_sale' ? 'Buys outright · ' : ''}
                  {s.commission_percent > 0 ? `${s.settlement_mode === 'firm_sale' ? 'Pays' : 'Keeps'} ${s.settlement_mode === 'firm_sale' ? 100 - s.commission_percent : s.commission_percent}% · ` : ''}
                  {s.last_counted_at ? `Last counted ${new Date(s.last_counted_at).toLocaleDateString()}` : 'Never counted'}
                </span>
              </div>

              <div style={figures}>
                {s.settlement_mode !== 'firm_sale' && <Figure label="On their shelf" value={`${s.pieces} pcs · ${mvr(s.at_shop_laar)}`} />}
                <Figure label={s.settlement_mode === 'firm_sale' ? 'Delivered, not billed' : 'Sold, not billed'} value={mvr(s.sold_unbilled_laar)} />
                <Figure label="Owes" value={mvr(s.owed_laar)} strong={s.owed_laar > 0} />
              </div>

              {s.items.length > 0 && (
                <ul style={{ listStyle: 'none', margin: '10px 0 0', padding: 0, display: 'grid', gap: 4 }}>
                  {s.items.map((it) => (
                    <li key={it.key} style={itemRow}>
                      <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{it.name}</span>
                      <span style={{ whiteSpace: 'nowrap', fontWeight: 600 }}>
                        {it.qty}
                        {it.days != null && it.days >= 14 && <span style={{ marginLeft: 8 }}><Badge color="orange">{it.days} days</Badge></span>}
                      </span>
                    </li>
                  ))}
                </ul>
              )}

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 12 }}>
                {can('trade.reconcile') && s.to_count.map((d) => (
                  <Btn key={d.id} small onClick={() => setCountId(d.id)}>
                    {s.to_count.length > 1 ? `Count ${d.delivery_number}` : 'Count'}
                  </Btn>
                ))}
                {can('trade.dispatch') && <Btn small variant="secondary" onClick={() => setSendTo(s.trade_account_id)}>Send more</Btn>}
                {s.sold_unbilled_laar > 0 && <Link to="/wholesale/invoicing" style={linkBtn}>Bill it</Link>}
                <Link to={`/wholesale/${s.trade_account_id}`} style={linkBtn}>Edit shop</Link>
                <Link to={`/wholesale/${s.trade_account_id}/statement`} style={linkBtn}>{s.owed_laar > 0 ? 'Statement and payment' : 'Statement'}</Link>
              </div>
            </section>
          ))}
        </div>
      )}

      {quiet > 0 && (
        <div style={{ marginTop: 14 }}>
          <Btn small variant="secondary" onClick={() => setShowQuiet((v) => !v)}>
            {showQuiet ? 'Hide shops with nothing' : `Show ${quiet} shop${quiet === 1 ? '' : 's'} with nothing`}
          </Btn>
        </div>
      )}

      {sendTo != null && (
        <SendToShopModal
          accountId={sendTo === 'any' ? undefined : sendTo}
          canOverride={isOwner}
          onClose={() => setSendTo(null)}
          onSent={() => { void load(); }}
        />
      )}
      {countId != null && (
        <CountDeliveryModal
          deliveryId={countId}
          onClose={() => setCountId(null)}
          onDone={(d, still) => {
            setCountId(null);
            setNotice(`${d.delivery_number} counted.${still > 0 ? ` ${still} still at the shop, to count next visit.` : ''}${d.has_mismatch ? ' Some pieces were not accounted for.' : ''}`);
            void load();
          }}
        />
      )}
    </PageShell>
  );
}

function Tile({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div style={tile}>
      <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--color-text-secondary)' }}>{label}</div>
      <div style={{ fontSize: 20, fontWeight: 700, margin: '2px 0' }}>{value}</div>
      <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>{note}</div>
    </div>
  );
}

function Figure({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div>
      <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>{label}</div>
      <div style={{ fontSize: 14, fontWeight: 700, color: strong ? 'var(--color-danger)' : 'var(--color-text)' }}>{value}</div>
    </div>
  );
}

const tiles: React.CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 200px), 1fr))', gap: 12, marginBottom: 16 };
const tile: React.CSSProperties = { padding: 14, borderRadius: 12, border: '1px solid var(--color-border)', background: 'var(--color-surface)' };
const card: React.CSSProperties = { padding: 14, borderRadius: 12, border: '1px solid var(--color-border)', background: 'var(--color-surface)' };
const figures: React.CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 140px), 1fr))', gap: 10, marginTop: 10 };
const itemRow: React.CSSProperties = {
  display: 'flex', justifyContent: 'space-between', gap: 12, fontSize: 13, padding: '6px 0',
  borderBottom: '1px solid var(--color-border-light)',
};
const linkBtn: React.CSSProperties = {
  display: 'inline-flex', alignItems: 'center', minHeight: 32, padding: '0 12px', borderRadius: 10,
  border: '1px solid var(--color-border)', color: 'var(--color-text)', fontWeight: 600, fontSize: 13, textDecoration: 'none',
};
const ok: React.CSSProperties = {
  marginBottom: 12, padding: 10, borderRadius: 10, fontSize: 13,
  background: 'color-mix(in srgb, var(--color-success) 12%, transparent)', border: '1px solid color-mix(in srgb, var(--color-success) 35%, transparent)',
};
